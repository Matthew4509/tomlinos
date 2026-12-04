// Third audit (December 2026) of the PHP server as an attacker sees it, plus HomeLink (the Tomlin link): every route
// against a locked screen and a signed-out session, requests from another site or another host name, bursts of 20 at
// every brake and cap, one person against another person's files and links, security headers on every kind of answer,
// and server files that are damaged, of the wrong shape, or held open by another program for a moment.
// Each finding is a test named after its ID: a P0 fails now and passes once fixed; P1 and P2 are marked todo.
// Against the real PHP server on throw-away data folders. Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
// The held-file tests hold a file from a second process with Windows file sharing (PowerShell), so they run on Windows only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { HomeLink, type Door, type KeyStore } from '../src/apps/tomlin/link.ts';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';
import { StandInHome } from './tomlin-home.ts';

const noPhp = !hasPhp && 'no PHP';
const noWin = process.platform !== 'win32' && 'holds a file with Windows file sharing';
// 3530: kept for this audit's own server (3530-3539).
const PORT = 3530;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-audit3-server-');
const A = join(data, 'accounts');
const PASS = 'copper-meadow-lantern-82';
const BOB_PASS = 'river-stone-harbour-9';
let php: ChildProcess;

type Jar = { c: string };
type Answer = { status: number; json: any; text: string; headers: Headers };

async function call(jar: Jar | null, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(jar?.c ? { Cookie: jar.c } : {}), ...headers },
    body: body === undefined ? undefined : body instanceof Uint8Array ? (body as BodyInit) : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set && jar) jar.c = set.split(';')[0];
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON: the test says so where it matters.
  }
  return { status: res.status, json, text, headers: res.headers };
}

/** The home PC's side of the door: no desktop header, no cookie. */
async function home(op: string, body: unknown): Promise<Answer> {
  return call(null, `tomlin.php?op=${op}`, body, { 'X-Desktop-Store': '' });
}

/** A request with a Host header of our choosing (fetch does not let a page, or Node's fetch, set one). */
function rawGet(path: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((done, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port: PORT, path, headers }, res => {
      let text = '';
      res.on('data', d => (text += d));
      res.on('end', () => done({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', fail);
    req.end();
  });
}

const b64url = (n: number): string => Array.from({ length: n }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[Math.floor(Math.random() * 64)]).join('');
const count = (all: Answer[]): Record<string, number> => all.reduce((m: Record<string, number>, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
/** The brakes' files, so one test's wrong tries do not hold up the next. */
const forgetTries = (): void => {
  for (const f of ['throttle.json', 'rates.json', 'rates-address.json', 'captcha.json']) rmSync(join(A, f), { force: true });
  for (const f of existsSync(A) ? readdirSync(A) : []) if (f.includes('.damaged-')) rmSync(join(A, f), { force: true });
};

/** A commit body for store.php: [u8 op][u16 key length][key][u8 version length][version] and, for a put, [u32 length][data]. */
function commit(ops: { op: 1 | 2 | 3; key: string; expect: string; data?: string | Uint8Array }[]): Uint8Array {
  const parts: Buffer[] = [];
  for (const o of ops) {
    const k = Buffer.from(o.key);
    const e = Buffer.from(o.expect);
    const head = Buffer.alloc(3);
    head[0] = o.op;
    head.writeUInt16LE(k.length, 1);
    parts.push(head, k, Buffer.from([e.length]), e);
    if (o.op === 1) {
      const d = Buffer.from(o.data ?? '');
      const len = Buffer.alloc(4);
      len.writeUInt32LE(d.length);
      parts.push(len, d);
    }
  }
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * Holds a file open from another program, as a virus scanner, a backup or Notepad does for a moment. `share` is what that
 * program lets others do meanwhile: 'None' (nothing), 'Read' (read, not replace or delete; the scanner kind), 'Delete'
 * (delete, not read). Resolves once it is held; the returned function lets go.
 */
async function hold(path: string, share: 'None' | 'Read' | 'Delete', seconds = 20): Promise<() => Promise<void>> {
  const ps = `$f = [System.IO.File]::Open('${path.replace(/'/g, "''")}', 'Open', 'Read', [System.IO.FileShare]::${share}); 'held'; [Console]::Out.Flush(); Start-Sleep -Seconds ${seconds}; $f.Close()`;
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

const owner: Jar = { c: '' };
const bob: Jar = { c: '' };
let ownerId = '';


async function signIn(jar: Jar, name: string, password: string): Promise<Answer> {
  jar.c = '';
  return call(jar, 'auth.php?op=login', { name, password });
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models-dir'), DESKTOP_TEST_CAPTCHA: '1' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${BASE}/storage.json`);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  const set = await call(owner, 'auth.php?op=setup', { name: 'owner', password: PASS });
  assert.equal(set.status, 200, set.text);
  ownerId = set.json.user.id;
  const made = await call(owner, 'auth.php?op=user-create', { name: 'bob', next: BOB_PASS, password: PASS });
  assert.equal(made.status, 200, made.text);
  assert.match(made.json.user.id, /^[0-9a-f]{16}$/);
  assert.equal((await signIn(bob, 'bob', BOB_PASS)).status, 200);
});

after(() => {
  php?.kill();
});

// ---- Guards that hold (kept so they stay held) ------------------------------------------------------------------------

const DATA_ROUTES: [string, unknown?][] = [
  ['store.php?op=keys'], ['store.php?key=/'], ['store.php?op=commit', commit([{ op: 1, key: crypto.randomUUID(), expect: '', data: 'x' }])],
  ['auth.php?op=sessions'], ['auth.php?op=history'], ['auth.php?op=users'], ['auth.php?op=revoke', { id: 'others' }], ['auth.php?op=site-front', { front: 'signin' }],
  ['tomlin.php?op=links', {}], ['tomlin.php?op=open', {}], ['tomlin.php?op=ask', {}], ['tomlin.php?op=answers', {}], ['tomlin.php?op=remove', { tokenHash: 'a'.repeat(64) }],
  ['chat.php?op=state'], ['chat.php?op=messages'], ['chat.php?op=settings'], ['chat.php?op=send', {}], ['chat.php?op=key', {}],
  ['mail.php?op=folders', {}], ['mail.php?op=send', {}], ['ai.php?op=settings'], ['ai.php?op=log'], ['ai.php?op=chat', {}], ['ai.php?op=save', {}],
  ['openrouter.php?op=settings'], ['openrouter.php?op=log'], ['openrouter.php?op=chat', {}],
  ['models.php?op=list'], ['models.php?op=remove', {}], ['apps.php?op=here'], ['apps.php?op=list'], ['apps.php?op=delete', {}],
  ['books.php?path=ping'], ['books.php?path=index'], ['calendar.php?op=fetch', { url: 'https://calendar.invalid/a.ics' }], ['update.php?op=check'], ['update.php?op=install', {}],
];

test('SRV3 guard: a locked screen and a signed-out session are refused by every route that reads or writes data', { skip: noPhp }, async () => {
  forgetTries();
  const jar: Jar = { c: '' };
  assert.equal((await signIn(jar, 'owner', PASS)).status, 200);
  assert.equal((await call(jar, 'auth.php?op=lock', {})).status, 200);
  const through: string[] = [];
  for (const [path, body] of DATA_ROUTES) {
    const locked = await call(jar, path, body);
    if (locked.status !== 423) through.push(`locked ${path} ${locked.status}`);
    const out = await call({ c: '' }, path, body);
    if (out.status !== 401) through.push(`signed out ${path} ${out.status}`);
    const forged = await call({ c: 'tomlinos=' + 'f'.repeat(64) }, path, body);
    if (forged.status !== 401) through.push(`made-up cookie ${path} ${forged.status}`);
  }
  for (const c of [jar.c, '']) {
    const model = await fetch(`${BASE}/models/some-model/a.json`, { headers: c ? { Cookie: c } : {} });
    if (model.status !== 423 && model.status !== 401) through.push(`model file ${model.status}`);
  }
  assert.deepEqual(through, []);
  // The locked screen's own status says only whether files are encrypted, never anything to guess the password with.
  const status = await call(jar, 'auth.php?op=status');
  assert.equal(status.json.locked, true);
  assert.equal(await call(jar, 'auth.php?op=logout', {}).then(r => r.status), 200);
});

test('SRV3 guard: a request without the desktop\'s header, from another site, or under another host name changes nothing', { skip: noPhp }, async () => {
  const noHeader = await fetch(`${BASE}/api/auth.php?op=lock`, { method: 'POST', headers: { Cookie: owner.c } });
  assert.equal(noHeader.status, 400);
  for (const origin of ['http://evil.invalid', 'null', `http://127.0.0.1:${PORT + 1}`, `https://127.0.0.1:${PORT}.evil.invalid`]) {
    const r = await call(owner, 'auth.php?op=lock', {}, { Origin: origin });
    assert.equal(r.status, 403, `Origin ${origin}`);
  }
  // DNS rebinding: another site's name pointed at this computer.
  for (const host of ['evil.invalid', `evil.invalid:${PORT}`, `127.0.0.1.evil.invalid:${PORT}`]) {
    const r = await rawGet('/api/auth.php?op=status', { Host: host, 'X-Desktop-Store': '1', Cookie: owner.c });
    assert.equal(r.status, 403, `Host ${host}: ${r.text}`);
  }
  // Reads are GET, changes are POST: a GET never locks, signs out or revokes.
  for (const op of ['lock', 'logout', 'revoke', 'unlock', 'password']) assert.equal((await call(owner, `auth.php?op=${op}`)).status, 405, op);
  // The cross-site preflight a custom header needs is never granted.
  const pre = await fetch(`${BASE}/api/store.php?op=commit`, { method: 'OPTIONS', headers: { Origin: 'http://evil.invalid', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-desktop-store' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), null);
  assert.equal((await call(owner, 'auth.php?op=status')).json.locked, false, 'still unlocked');
});

test('SRV3 guard: the security headers are on every answer: pages, scripts, not found, API answers and API refusals', { skip: noPhp }, async () => {
  const want = ['content-security-policy', 'x-content-type-options', 'referrer-policy', 'x-frame-options'];
  const missing: string[] = [];
  const check = (what: string, h: Headers) => {
    for (const name of want) if (!h.get(name)) missing.push(`${what}: ${name}`);
    if (!/frame-ancestors/.test(h.get('content-security-policy') ?? '') && h.get('x-frame-options') === null) missing.push(`${what}: framing`);
    if (h.get('x-powered-by')) missing.push(`${what}: X-Powered-By`);
  };
  for (const p of ['/', '/index.html', '/style.css', '/robots.txt', '/storage.json', '/nope', '/%00', '/.htaccess', '/api/nope.php', '/models/x/y.json', '/api/store.php']) {
    check(p, (await fetch(BASE + p)).headers);
  }
  for (const [path, body] of [['auth.php?op=status'], ['auth.php?op=nope', {}], ['auth.php?op=login', 'not json'], ['store.php?key=..%2f..%2fx'], ['tomlin.php?op=poll', {}]] as [string, unknown?][]) {
    check(path, (await call(owner, path, body)).headers);
  }
  assert.deepEqual(missing, []);
  assert.equal((await fetch(BASE + '/index.html')).headers.get('x-content-type-options'), 'nosniff');
});

test('SRV3 guard: one person cannot reach another\'s files, by id or by a path trick, and bad bodies leak nothing', { skip: noPhp }, async () => {
  const key = crypto.randomUUID();
  const put = await call(owner, 'store.php?op=commit', commit([{ op: 1, key, expect: '', data: 'owner secret words' }]));
  assert.equal(put.status, 200, put.text);
  const theirs = await call(bob, `store.php?key=${key}`);
  assert.equal(theirs.status, 404, 'the owner\'s record is not in bob\'s store');
  assert.ok(!(await call(bob, 'store.php?op=keys')).text.includes(key));
  // Bob writing that key writes his own record, never the owner's.
  assert.equal((await call(bob, 'store.php?op=commit', commit([{ op: 1, key, expect: '', data: 'bob' }]))).status, 200);
  assert.equal((await call(owner, `store.php?key=${key}`)).text, 'owner secret words');
  const tricks = ['../' + ownerId + '/objects/' + key, '..%2f..', key.toUpperCase(), key + '%00', key + '\\..', '..\\..\\accounts\\users.json', '/../../accounts', '%2e%2e%2f', key + '.tmp', 'root', ' ' + key, key.replace(/-/g, '/'), 'ｒｏｏｔ', '.'.repeat(300)];
  for (const t of tricks) {
    const r = await call(bob, `store.php?key=${encodeURIComponent(t)}`);
    assert.equal(r.status, 400, `${t}: ${r.status}`);
    const c = await call(bob, 'store.php?op=commit', commit([{ op: 1, key: t, expect: '', data: 'x' }]));
    assert.equal(c.status, 400, `commit ${t}: ${c.status}`);
  }
  const leaks: string[] = [];
  for (const op of ['password', 'pin', 'totp-begin', 'vault', 'recovery-key', 'revoke', 'unlock-email', 'site-front', 'vault-rewrap', 'recover-start', 'recover-finish', 'unlock-link', 'code']) {
    for (const body of ['null', '[1]', '{"password":["x"],"next":{"a":1},"id":[1],"state":[1],"pin":5,"rkAuth":[1],"iter":"x","email":[1],"front":{},"name":{"a":1}}']) {
      const r = await call(bob, `auth.php?op=${op}`, body);
      if (r.status >= 500 || /[A-Z]:\\|\/Users\/|\.php|Stack trace|#0 /.test(r.text)) leaks.push(`${op} ${body.slice(0, 12)} ${r.status} ${r.text.slice(0, 100)}`);
    }
  }
  for (const [path, body] of [['store.php?op=commit', new Uint8Array([1, 255, 255])], ['tomlin.php?op=ask', '{"box":[1]}'], ['tomlin.php?op=open', '[]'], ['chat.php?op=send', '{"to":[1]}'], ['mail.php?op=list', '{"account":5}'], ['calendar.php?op=fetch', '{"url":{"a":1}}']] as [string, unknown][]) {
    const r = await call(bob, path, body);
    if (r.status >= 500 || /[A-Z]:\\|\/Users\/|Stack trace|#0 /.test(r.text)) leaks.push(`${path} ${r.status} ${r.text.slice(0, 100)}`);
  }
  assert.deepEqual(leaks, []);
  forgetTries();
  assert.equal((await signIn(bob, 'bob', BOB_PASS)).status, 200, 'a second person still works after all that');
});

test('SRV3 guard: 20 saves at once never take a person past the storage or file-count limit', { skip: noPhp }, async () => {
  // A second server with a 1 MB quota and 30 files each (3531).
  const port = 3531;
  const small = tempDir('desktop-audit3-quota-');
  await portFree(port);
  const server = spawn(PHP, ['-d', 'display_errors=0', '-S', `127.0.0.1:${port}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: small, DESKTOP_QUOTA_MB: '1', DESKTOP_MAX_FILES: '30' }, stdio: 'ignore',
  });
  try {
    const at = (p: string, jar: Jar, body?: Uint8Array | object, headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${port}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', Cookie: jar.c, ...headers }, body: body instanceof Uint8Array ? (body as BodyInit) : body ? JSON.stringify(body) : undefined });
    let up = false;
    for (let i = 0; i < 50 && !up; i++) up = await fetch(`http://127.0.0.1:${port}/storage.json`).then(() => true, () => false) || (await new Promise(r => setTimeout(r, 100)), false);
    const jar: Jar = { c: '' };
    const set = await at('auth.php?op=setup', jar, { name: 'owner', password: PASS });
    jar.c = (set.headers.get('set-cookie') ?? '').split(';')[0];
    // 20 saves of 100 KB each at once: at most 10 fit in 1 MB.
    const big = await Promise.all(Array.from({ length: 20 }, () => at('store.php?op=commit', jar, commit([{ op: 1, key: crypto.randomUUID(), expect: '', data: 'x'.repeat(100_000) }]))));
    const ok = big.filter(r => r.status === 200).length;
    assert.ok(ok <= 10 && big.every(r => r.status === 200 || r.status === 507), `${ok} of 20 got through: ${big.map(r => r.status)}`);
    const store = join(small, 'users', readdirSync(join(small, 'users'))[0]);
    assert.ok(Number(readFileSync(join(store, '.usage'), 'utf8')) <= 1048576, 'the kept total is inside the quota');
    // 20 tiny new files at once against the 30-file cap (with what is there already).
    const tiny = await Promise.all(Array.from({ length: 40 }, () => at('store.php?op=commit', jar, commit([{ op: 1, key: crypto.randomUUID(), expect: '', data: '' }]))));
    assert.ok(tiny.some(r => r.status === 507));
    assert.ok(Number(readFileSync(join(store, '.count'), 'utf8')) <= 30, 'the kept count is inside the cap');
    // One save bigger than the whole quota is refused too.
    const lie = await at('store.php?op=commit', jar, commit([{ op: 1, key: crypto.randomUUID(), expect: '', data: 'y'.repeat(2_000_000) }]));
    assert.equal(lie.status, 507);
  } finally {
    server.kill();
  }
});

test('SRV3 guard: with encryption on, the store takes no plain record, and a locked screen never sees the wrapped key', { skip: noPhp }, async () => {
  forgetTries();
  const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64');
  const on = await call(bob, 'auth.php?op=vault', { state: 'migrating-on', password: BOB_PASS, salt: b64(16), iter: 100000, wrapPw: b64(40), wrapRk: b64(40), rkAuth: 'ab'.repeat(32) });
  assert.equal(on.status, 200, on.text);
  const plain = await call(bob, 'store.php?op=commit', commit([{ op: 1, key: crypto.randomUUID(), expect: '', data: 'plain words' }]), { 'X-Store-Sealed': '1' });
  assert.equal(plain.status, 409, 'a plain record while sealing');
  const claimPlain = await call(bob, 'store.php?op=commit', commit([{ op: 1, key: crypto.randomUUID(), expect: '', data: 'plain words' }]), { 'X-Store-Sealed': '0' });
  assert.equal(claimPlain.status, 409, 'a page that thinks encryption is off');
  const noClaim = await call(bob, 'store.php?op=commit', commit([{ op: 1, key: crypto.randomUUID(), expect: '', data: 'plain words' }]));
  assert.equal(noClaim.status, 409, 'no claim at all');
  assert.ok((await call(bob, 'auth.php?op=status')).json.vaultKeys.wrapPw, 'unlocked: the page gets its wrapped key');
  assert.equal((await call(bob, 'auth.php?op=lock', {})).status, 200);
  const locked = await call(bob, 'auth.php?op=status');
  assert.equal(locked.json.vaultKeys.wrapPw, undefined, 'locked: no wrapped key to guess the password against');
  assert.equal(locked.json.vaultKeys.salt, undefined);
  assert.equal((await call(bob, 'auth.php?op=unlock', { password: BOB_PASS })).status, 200);
  // Back to off for the tests after this one.
  assert.equal((await call(bob, 'auth.php?op=vault', { state: 'migrating-off', password: BOB_PASS })).status, 200);
  assert.equal((await call(bob, 'auth.php?op=vault', { state: 'off' })).status, 200);
});

test('SRV3 guard: 20 requests at once never get past a brake or a cap', { skip: noPhp }, async () => {
  forgetTries();
  // Wrong passwords, each with its own picture answered right: the hold comes after 5, whatever arrives at once.
  const pictures: any[] = [];
  for (let i = 0; i < 20; i++) pictures.push((await call(null, 'auth.php?op=captcha')).json);
  const wrong = await Promise.all(pictures.map(p => call({ c: '' }, 'auth.php?op=login', { name: 'bob', password: 'wrong-' + Math.random(), captchaId: p.id, captcha: p.answer })));
  assert.equal(count(wrong)['401'], 5, JSON.stringify(count(wrong)));
  forgetTries();
  // Unlock tries: 5, then signed out, however many arrive together.
  const jar: Jar = { c: '' };
  assert.equal((await signIn(jar, 'owner', PASS)).status, 200);
  assert.equal((await call(jar, 'auth.php?op=pin', { password: PASS, pin: '4821' })).status, 200);
  await call(jar, 'auth.php?op=lock', {});
  const pins = await Promise.all(Array.from({ length: 20 }, (_, i) => call(jar, 'auth.php?op=unlock', { pin: String(5000 + i) })));
  assert.equal(count(pins)['403'], 4, JSON.stringify(count(pins)));
  assert.equal((await call(jar, 'auth.php?op=unlock', { pin: '4821' })).status, 401, 'signed out after the burst: the right PIN no longer opens it');
  forgetTries();
  // Linking tries from one address: 10 in ten minutes.
  const tries = await Promise.all(Array.from({ length: 20 }, () => home('pair-ask', { v: 1, pairId: b64url(22) })));
  assert.equal(count(tries)['429'], 10, JSON.stringify(count(tries)));
  forgetTries();
});

/** A link made through the door with made-up keys (the server never opens them), confirmed by `jar`. */
async function makeLink(jar: Jar): Promise<{ token: string; tokenHash: string; pairId: string }> {
  forgetTries();
  const pairId = b64url(22);
  const opened = await call(jar, 'tomlin.php?op=open', { v: 1, pairId, ask: { v: 1, pub: b64url(87), nonce: b64url(22), name: 'Laptop', mac: b64url(43) } });
  assert.equal(opened.status, 200, opened.text);
  assert.equal((await home('pair-ask', { v: 1, pairId })).status, 200);
  const token = b64url(43);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const ans = await home('pair-answer', { v: 1, pairId, answer: { v: 1, pub: b64url(87), id: b64url(12), name: 'Home PC', tokenHash, mac: b64url(43) } });
  assert.equal(ans.status, 200, ans.text);
  assert.equal((await call(jar, 'tomlin.php?op=confirm', { pairId, ok: true })).status, 200);
  return { token, tokenHash, pairId };
}

test('SRV3 guard: HomeLink: a code works once; another person cannot list, use, read, confirm or remove a link; a removed link stays dead', { skip: noPhp }, async () => {
  const { token, tokenHash, pairId } = await makeLink(owner);
  assert.equal((await home('pair-ask', { v: 1, pairId })).status, 404, 'a used code');
  assert.equal((await home('pair-answer', { v: 1, pairId, answer: { v: 1, pub: b64url(87), id: b64url(12), name: 'Other', tokenHash: 'c'.repeat(64), mac: b64url(43) } })).status, 404);
  assert.deepEqual((await call(bob, 'tomlin.php?op=links', {})).json, { links: [] });
  const box = b64url(80);
  for (const op of ['ask', 'answers']) assert.equal((await call(bob, `tomlin.php?op=${op}`, { tokenHash, id: box.slice(0, 16), box, after: -1 })).status, 401, op);
  assert.equal((await call(bob, 'tomlin.php?op=confirm', { pairId, ok: false })).status, 404);
  await call(bob, 'tomlin.php?op=remove', { tokenHash });
  assert.equal((await home('poll', { v: 1, token, name: 'Home PC', version: '1', wait: 0 })).status, 200, 'bob\'s remove did nothing');
  // The browser's doors never take a token; the home PC's never a session.
  assert.equal((await call(owner, 'tomlin.php?op=links', { token })).status, 400);
  // 20 waiting requests at most, however many arrive at once.
  const asks = await Promise.all(Array.from({ length: 30 }, () => {
    const b = b64url(60);
    return call(owner, 'tomlin.php?op=ask', { tokenHash, id: b.slice(0, 16), box: b });
  }));
  assert.equal(count(asks)['200'], 20, JSON.stringify(count(asks)));
  assert.equal((await call(owner, 'tomlin.php?op=remove', { tokenHash })).status, 200);
  for (const op of ['poll', 'answer', 'bye']) assert.equal((await home(op, { v: 1, token, name: 'Home PC', version: '1', id: box.slice(0, 16), n: 0, box, done: true })).status, 401, op);
  // A code that ran out cannot be used.
  const late = b64url(22);
  await call(owner, 'tomlin.php?op=open', { v: 1, pairId: late, ask: { v: 1, pub: b64url(87), nonce: b64url(22), name: 'Laptop', mac: b64url(43) } });
  const pairings = JSON.parse(readFileSync(join(data, 'tomlin', 'pairings.json'), 'utf8'));
  pairings[late].expires = Math.floor(Date.now() / 1000) - 1;
  writeFileSync(join(data, 'tomlin', 'pairings.json'), JSON.stringify(pairings));
  assert.equal((await home('pair-ask', { v: 1, pairId: late })).status, 404);
  forgetTries();
});

test('SRV3 guard: a cut-short or byte-order-marked brake file is set aside; a cut-short people file is refused, never emptied', { skip: noPhp }, async () => {
  forgetTries();
  writeFileSync(join(A, 'throttle.json'), '{"ip":{"127');
  assert.equal((await signIn({ c: '' }, 'owner', PASS)).status, 200);
  const users = readFileSync(join(A, 'users.json'));
  writeFileSync(join(A, 'users.json'), users.subarray(0, 100));
  const r = await signIn({ c: '' }, 'owner', PASS);
  assert.ok(r.status >= 500, 'refused');
  assert.ok(!/[A-Z]:\\|\/Users\//.test(r.text), 'no path in the words');
  assert.equal(readFileSync(join(A, 'users.json')).length, 100, 'left as it was for the owner to mend');
  writeFileSync(join(A, 'users.json'), users);
  forgetTries();
});

// ---- P0 ---------------------------------------------------------------------------------------------------------------

test('SRV3-P0-1: a sign-in brake file of the wrong shape stops every sign-in for everyone, for good (it is never set aside)', { skip: noPhp }, async () => {
  forgetTries();
  // Valid JSON, wrong inside: one address's list of tries is a word. (Cut short, or with a byte-order mark, it is set aside.)
  writeFileSync(join(A, 'throttle.json'), JSON.stringify({ ip: { '127.0.0.1': 'x' }, name: {} }));
  try {
    const first = await signIn({ c: '' }, 'owner', PASS);
    const second = await signIn({ c: '' }, 'bob', BOB_PASS);
    const third = await signIn({ c: '' }, 'owner', PASS);
    assert.deepEqual([first.status, second.status, third.status], [200, 200, 200], `${first.text} | ${third.text}`);
  } finally {
    forgetTries();
  }
});

// ---- P1 ---------------------------------------------------------------------------------------------------------------

test('SRV3-P1-1: a people file saved with a byte-order mark (Notepad) stops every sign-in with "could not finish"', { skip: noPhp, todo: 'P1' }, async () => {
  forgetTries();
  const users = readFileSync(join(A, 'users.json'));
  writeFileSync(join(A, 'users.json'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), users]));
  try {
    const r = await signIn({ c: '' }, 'owner', PASS);
    assert.equal(r.status, 200, r.text);
  } finally {
    writeFileSync(join(A, 'users.json'), users);
    forgetTries();
  }
});

test('SRV3-P1-2: a session file another program holds for a moment is deleted by someone else\'s sign-in, signing that person out', { skip: noPhp || noWin, todo: 'P1' }, async () => {
  forgetTries();
  const jar: Jar = { c: '' };
  assert.equal((await signIn(jar, 'bob', BOB_PASS)).status, 200);
  const file = join(A, 'sessions', createHash('sha256').update(jar.c.split('=')[1]).digest('hex') + '.json');
  const release = await hold(file, 'Delete');
  try {
    assert.equal((await signIn({ c: '' }, 'owner', PASS)).status, 200);
  } finally {
    await release();
  }
  assert.ok(existsSync(file), 'bob\'s session file is still there');
  assert.equal((await call(jar, 'auth.php?op=status')).json.signedIn, true, 'bob is still signed in');
});

test('SRV3-P1-3: with the tries file held for a moment, Calendar, Books and Mail answer 500 with an empty page instead of "try again"', { skip: noPhp || noWin, todo: 'P1' }, async () => {
  forgetTries();
  writeFileSync(join(A, 'rates.json'), '{}');
  const release = await hold(join(A, 'rates.json'), 'None');
  const got: string[] = [];
  try {
    for (const [path, body] of [['calendar.php?op=fetch', { url: 'https://calendar.invalid/a.ics' }], ['books.php?path=book/11'], ['mail.php?op=folders', {}]] as [string, unknown?][]) {
      const r = await call(owner, path, body);
      got.push(`${path} ${r.status} ${r.json?.error ? 'words' : 'no words'}`);
    }
  } finally {
    await release();
    forgetTries();
  }
  assert.deepEqual(got, ['calendar.php?op=fetch 503 words', 'books.php?path=book/11 503 words', 'mail.php?op=folders 503 words']);
});

test('SRV3-P1-4: a cut-short linking file stops every HomeLink call, every account and every home PC, until mended by hand', { skip: noPhp, todo: 'P1' }, async () => {
  const { token, tokenHash } = await makeLink(owner);
  writeFileSync(join(data, 'tomlin', 'pairings.json'), '{"abc');
  try {
    const poll = await home('poll', { v: 1, token, name: 'Home PC', version: '1', wait: 0 });
    const list = await call(owner, 'tomlin.php?op=links', {});
    assert.deepEqual([poll.status, list.status], [200, 200], `${poll.text} | ${list.text}`);
  } finally {
    rmSync(join(data, 'tomlin', 'pairings.json'), { force: true });
    await call(owner, 'tomlin.php?op=remove', { tokenHash });
  }
});

test('SRV3-P1-5: a save over a file a scanner holds answers "nothing was lost; try again", blocks every other read, then lands by itself, and the retry is told another window changed it', { skip: noPhp || noWin, todo: 'P1' }, async () => {
  const key = crypto.randomUUID();
  const other = crypto.randomUUID();
  const put = await call(owner, 'store.php?op=commit', commit([{ op: 1, key, expect: '', data: 'one' }, { op: 1, key: other, expect: '', data: 'other' }]));
  const v = put.json.versions[key];
  const file = join(data, 'users', ownerId, 'objects', key.slice(0, 2), key);
  const release = await hold(file, 'Read');
  let saved: Answer;
  let elsewhere: Answer;
  try {
    saved = await call(owner, 'store.php?op=commit', commit([{ op: 1, key, expect: v, data: 'two' }]));
    elsewhere = await call(owner, `store.php?key=${other}`);
  } finally {
    await release();
  }
  const after = await call(owner, `store.php?key=${key}`);
  const retry = await call(owner, 'store.php?op=commit', commit([{ op: 1, key, expect: v, data: 'two' }]));
  assert.equal(elsewhere!.status, 200, 'another file still opens while one is held');
  assert.ok(saved!.status === 503 && after.text === 'one' || saved!.status === 200, `refused (${saved!.status}) yet stored "${after.text}" afterwards`);
  assert.notEqual(retry.status, 409, 'the retry of the person\'s own save is not a conflict with "another window"');
});

test('SRV3-P1-6: deleting a file a scanner holds is answered "done", the totals drop, and the file stays on the server for good', { skip: noPhp || noWin, todo: 'P1' }, async () => {
  const key = crypto.randomUUID();
  const put = await call(owner, 'store.php?op=commit', commit([{ op: 1, key, expect: '', data: 'to be deleted' }]));
  const v = put.json.versions[key];
  const file = join(data, 'users', ownerId, 'objects', key.slice(0, 2), key);
  const release = await hold(file, 'Read');
  let del: Answer;
  try {
    del = await call(owner, 'store.php?op=commit', commit([{ op: 2, key, expect: v }]));
  } finally {
    await release();
  }
  const still = existsSync(file);
  assert.ok(del!.status !== 200 || !still, `answered ${del!.status} yet the record is ${still ? 'still on disk' : 'gone'}`);
});

test('SRV3-P1-7: the picture check can be read off its own SVG text by a program', { skip: noPhp, todo: 'P1 (open since the November audit)' }, async () => {
  forgetTries();
  const pic = (await call(null, 'auth.php?op=captcha')).json;
  // Each digit is drawn from one fixed path; read them left to right.
  const glyphs: Record<string, string> = {};
  for (let d = 2; d <= 9; d++) {
    // Learn the paths from pictures whose answers the test server gives out.
    for (let i = 0; i < 30 && !Object.values(glyphs).includes(String(d)); i++) {
      const p = (await call(null, 'auth.php?op=captcha')).json;
      const paths = [...String(p.svg).matchAll(/<path d="([^"]+)" transform="translate\((\d+)/g)].map(m => m[1]);
      paths.forEach((path, n) => (glyphs[path] = p.answer[n]));
    }
  }
  const read = [...String(pic.svg).matchAll(/<path d="([^"]+)" transform="translate\((\d+)/g)].sort((a, b) => Number(a[2]) - Number(b[2])).map(m => glyphs[m[1]] ?? '?').join('');
  forgetTries();
  assert.notEqual(read, pic.answer, 'a program read the picture');
});

test('SRV3-P1-8: a cut-short list of store apps loses every other app from the list when the owner deletes one (run by PHP directly)', { skip: noPhp, todo: 'P1' }, () => {
  const dir = tempDir('desktop-audit3-apps-').replace(/\\/g, '/');
  const out = execFileSync(PHP, ['-r', `
require 'server/lib/http.php'; require 'server/lib/auth.php'; require 'server/lib/outbound.php'; require 'server/lib/appstore.php';
$web = '${dir}/web'; $data = '${dir}/data';
foreach (['tetris', 'snake'] as $a) { @mkdir("$web/apps/$a", 0755, true); file_put_contents("$web/apps/$a/index.html", 'x'); }
@mkdir($data, 0700, true);
$full = json_encode(['tetris' => ['title' => 'Tetris'], 'snake' => ['title' => 'Snake']]);
file_put_contents("$data/appstore.json", substr($full, 0, 30));
try { appstore_delete('tetris', $data, $web); echo 'deleted '; } catch (Throwable $e) { echo 'refused '; }
echo (string) file_get_contents("$data/appstore.json");`], { encoding: 'utf8', cwd: join(import.meta.dirname, '..') });
  assert.match(out, /refused|snake/, `the list now reads: ${out}`);
});

/** A KeyStore over the person's files, made exactly as src/apps/tomlin.ts makes it (copied: it is not exported). */
function keyStoreOver(fs: FileSystem): KeyStore {
  const KEYS_PATH = '/System/tomlin-link.json';
  return {
    read: async () => ((await fs.exists(KEYS_PATH)) ? fs.readText(KEYS_PATH) : null),
    write: async text => {
      await fs.ensureFolder('/System', { hidden: true });
      await fs.writeText(KEYS_PATH, text, { hidden: true });
    },
    remove: async () => {
      if (await fs.exists(KEYS_PATH)) await fs.remove([KEYS_PATH]);
    },
  };
}

test('SRV3-P1-9 (B13): a System folder that cannot be read looks like "no keys", and Connect then removes the working link', { skip: noPhp, todo: 'P1 (B13, partly fixed)' }, async () => {
  forgetTries();
  const door: Door = async (op, body) => {
    const r = await call(owner, `tomlin.php?op=${op}`, body);
    if (r.status !== 200) throw Object.assign(new Error(String(r.json?.error ?? r.status)), { status: r.status, data: r.json ?? {} });
    return r.json;
  };
  const memory = new MemoryStore();
  const files = new FileSystem(memory);
  const link = new HomeLink(door, keyStoreOver(files), { pairEveryMs: 30, answerEveryMs: 20 });
  await link.load();
  const homePc = new StandInHome(BASE);
  try {
    const { shown } = await link.newWebCode();
    await link.startPairing('Laptop', homePc.shownCode);
    const waiting = link.awaitPairing();
    assert.equal(await homePc.link(shown, 'none'), '');
    await waiting;
    const tokenHash = link.tokenHash!;
    // The System folder's record is damaged (a cut-off save from before, a disk fault): the keys file is still there.
    const root = JSON.parse(new TextDecoder().decode((await memory.get('/'))!.data));
    const system = root.entries.find((e: { name: string }) => e.name === 'System');
    await memory.commit([{ op: 'put', key: system.id, expect: '*', data: new TextEncoder().encode('{"v":1,"entr') }]);
    // The window is opened again.
    const again = new HomeLink(door, keyStoreOver(new FileSystem(memory)), { pairEveryMs: 30, answerEveryMs: 20 });
    const loaded = await again.load();
    let connected = true;
    try {
      await again.newWebCode();
    } catch {
      connected = false;
    }
    const listed = ((await call(owner, 'tomlin.php?op=links', {})).json.links as { tokenHash: string }[]).map(l => l.tokenHash);
    assert.ok(loaded.note !== '' || !connected, 'the window says the keys could not be read, or Connect asks first');
    assert.ok(listed.includes(tokenHash), 'the working link is still on the server after Connect');
  } finally {
    homePc.stop();
    forgetTries();
  }
});

// ---- P2 ---------------------------------------------------------------------------------------------------------------

test('SRV3-P2-1: once 2,000 other addresses have tried linking, nobody can link for ten minutes', { skip: noPhp, todo: 'P2' }, async () => {
  forgetTries();
  const now = Math.floor(Date.now() / 1000);
  const seeded: Record<string, unknown> = {};
  for (let i = 0; i < 2000; i++) seeded[`tomlinpair:2001:db8:${i.toString(16)}::/64`] = { w: 600, t: [now] };
  writeFileSync(join(A, 'rates-address.json'), JSON.stringify(seeded));
  try {
    const r = await home('pair-ask', { v: 1, pairId: b64url(22) });
    assert.notEqual(r.status, 429, 'a new address is refused because others filled the file');
  } finally {
    forgetTries();
  }
});

test('SRV3-P2-2: a sign-in answered "could not read its files" (people file held) still counts as a wrong try', { skip: noPhp || noWin, todo: 'P2' }, async () => {
  forgetTries();
  const release = await hold(join(A, 'users.json'), 'None');
  try {
    assert.equal((await signIn({ c: '' }, 'owner', PASS)).status, 503);
  } finally {
    await release();
  }
  const t = existsSync(join(A, 'throttle.json')) ? JSON.parse(readFileSync(join(A, 'throttle.json'), 'utf8')) : {};
  forgetTries();
  assert.equal(t.name?.['owner|127.0.0.1'], undefined, 'no try counted against the owner for the server\'s own fault');
});

// The cap on people, last: it fills the desktop.
test('SRV3 guard: 20 "add a person" at once never pass the cap on people', { skip: noPhp }, async () => {
  forgetTries();
  const jar: Jar = { c: '' };
  assert.equal((await signIn(jar, 'owner', PASS)).status, 200);
  const made = await Promise.all(Array.from({ length: 20 }, (_, i) => call(jar, 'auth.php?op=user-create', { name: `person${i}`, next: `pale-harbour-lamp-${i}`, password: PASS })));
  assert.equal(count(made)['200'], 8, JSON.stringify(count(made)));
  assert.equal((await call(jar, 'auth.php?op=users')).json.users.length, 10);
});
