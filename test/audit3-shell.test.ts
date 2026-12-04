// Third audit (December 2026) of the shell: the desktop's saved settings (src/shell/session.ts), the accounts API
// (server/api/auth.php, server/lib/auth.php) against the real PHP server on a throw-away data folder, and About >
// Credits. A test without `todo` is a P0 that fails now and passes once fixed; `todo` marks a P1 or P2 finding (fails
// now); tests named "holds" are rules that hold today and must keep holding. The browser half is
// test/browser-audit3-shell.mjs.
// Run: node --test test/audit3-shell.test.ts   (PHP_BIN, or php on the PATH, for the server tests)
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystem } from '../src/fs/fs.ts';
import { MemoryStore } from '../src/store/memory-store.ts';
import { StoreError, type StoreRecord } from '../src/store/store.ts';
import { Session, SESSION_PATH } from '../src/shell/session.ts';
import { PHP, hasPhp, portFree } from './php-bin.ts';

const root = join(import.meta.dirname, '..');
// Session.touch() waits with window.setTimeout: the page's timers are Node's here.
(globalThis as { window?: unknown }).window ??= globalThis;

// ---- The saved settings (session.json) ---------------------------------------------------------------------------------

/** The settings someone has made over weeks: a theme, a picture, pinned apps, a lock, icon places. */
const REAL = JSON.stringify({
  v: 1, theme: 'dark', wallpaper: { kind: 'picture', path: '/Pictures/Harbour.png' }, pinned: ['mail', 'sheet', 'write'],
  lock: { idle: 30, saver: 'clock', chosen: true, lock: true, panic: true, look: 'plain', words: { title: 'Sign in', user: 'Username', pass: 'Password', button: 'Continue' }, sheet: { kind: 'stock', title: '' } },
  icons: { 'name:Budget.xlsx': [3, 4], 'name:Letters': [5, 1] }, bin: { clear: 'never', days: 30, limitMb: 500 }, aiHistoryDays: 7,
});

async function withSettings(text: string): Promise<FileSystem> {
  const fs = new FileSystem(new MemoryStore());
  await fs.ensureFolder('/System', { hidden: true });
  await fs.writeText(SESSION_PATH, text, { hidden: true });
  return fs;
}

test('SHL3-P0-1: a settings file cut short is reported and kept, never replaced by the defaults on the next change', async () => {
  const cut = REAL.slice(0, Math.floor(REAL.length / 2));
  const fs = await withSettings(cut);
  const s = new Session(fs);
  let told: unknown = null;
  s.onSaveError = e => (told = e);
  await s.load();
  // One small change, as any drag of a desktop icon makes.
  s.data.icons['name:New folder'] = [0, 7];
  s.touch();
  await s.flush();
  // Kept under another name (the settings start again from the defaults), and the person told.
  const kept = (await fs.list('/System', true)).filter(e => e.name.startsWith('session.damaged-'));
  const keptText = kept.length ? await fs.readText('/System/' + kept[0].name) : '';
  assert.ok(keptText === cut && told !== null,
    `the damaged file was written over without a word (told: ${told !== null}); what was there: theme dark, a picture, 3 pinned apps, a 30-minute lock; kept copies: ${kept.length}`);
});

test('SHL3-P0-1 (variant): a settings file of the wrong shape (a list, not an object) is kept, not replaced by the defaults', async () => {
  const fs = await withSettings(`[${REAL}]`);
  const s = new Session(fs);
  let told: unknown = null;
  s.onSaveError = e => (told = e);
  await s.load();
  s.data.theme = 'glass';
  s.touch();
  await s.flush();
  const kept = (await fs.list('/System', true)).filter(e => e.name.startsWith('session.damaged-'));
  const keptText = kept.length ? await fs.readText('/System/' + kept[0].name) : '';
  assert.ok(keptText.includes('Harbour.png') && told !== null, `the list holding the real settings was replaced silently (kept copies: ${kept.length})`);
});

test('holds: a settings read refused by the server (503) is never taken as "none" and saved over', async () => {
  const fs0 = await withSettings(REAL);
  const store = fs0.store as MemoryStore;
  let fail = true;
  const flaky = {
    label: 'flaky',
    async get(key: string): Promise<StoreRecord | null> {
      if (fail && key !== '/') throw new StoreError('The server is busy (503).', 503);
      return store.get(key);
    },
    commit: (ops: Parameters<MemoryStore['commit']>[0]) => store.commit(ops),
  };
  const fs = new FileSystem(flaky as never);
  const s = new Session(fs);
  s.onSaveError = () => {};
  await s.load();
  fail = false;
  s.data.theme = 'glass';
  s.touch();
  await s.flush();
  assert.equal(await fs0.readText(SESSION_PATH), REAL);
});

test('SHL3-P1-1: an app from the App Store whose id has a digit stays pinned to Start after a reload', { todo: 'P1' }, async () => {
  // Store ids are /^[a-z][a-z0-9]{1,30}$/ (server/lib/appstore.php, src/shell/installed.ts); session.ts keeps only /^[a-z]{1,32}$/.
  const fs = await withSettings(REAL);
  const s = new Session(fs);
  await s.load();
  s.data.pinned = ['mail', 'sheet', 'write', 'tetris2'];
  s.touch();
  await s.flush();
  const again = new Session(fs);
  await again.load();
  assert.deepEqual(again.data.pinned, ['mail', 'sheet', 'write', 'tetris2']);
});

test('SHL3-P1-2: an app pinned in one tab and another pinned in a second tab are both pinned after a reload', { todo: 'P1' }, async () => {
  const store = new MemoryStore();
  const a = new FileSystem(store);
  await a.ensureFolder('/System', { hidden: true });
  await a.writeText(SESSION_PATH, REAL, { hidden: true });
  const sa = new Session(a);
  const sb = new Session(new FileSystem(store));
  await sa.load();
  await sb.load();
  sa.data.pinned = [...sa.data.pinned!, 'calendar'];
  sa.touch();
  await sa.flush();
  sb.data.pinned = [...sb.data.pinned!, 'contacts'];
  sb.touch();
  await sb.flush();
  const fresh = new Session(a);
  await fresh.load();
  assert.ok(fresh.data.pinned!.includes('calendar') && fresh.data.pinned!.includes('contacts'), `pinned now: ${JSON.stringify(fresh.data.pinned)}`);
});

test('SHL3-P1-3: a setting this version does not know (written by a newer version) survives a change made here', { todo: 'P1' }, async () => {
  const fs = await withSettings(JSON.stringify({ ...JSON.parse(REAL), taskbarSide: 'left' }));
  const s = new Session(fs);
  await s.load();
  s.data.theme = 'olive';
  s.touch();
  await s.flush();
  assert.match(await fs.readText(SESSION_PATH), /taskbarSide/);
});

// ---- About > Credits -----------------------------------------------------------------------------------------------------

test('holds: every package under server/vendor is credited at the version composer.lock has', () => {
  const listed = JSON.parse(readFileSync(join(root, 'public', 'vendor', 'claude-php-packages.json'), 'utf8')) as Array<{ name: string; version: string; license: string }>;
  const lock = JSON.parse(readFileSync(join(root, 'server', 'composer.lock'), 'utf8')) as { packages: Array<{ name: string; version: string }> };
  for (const p of lock.packages) {
    const row = listed.find(r => r.name === p.name);
    assert.ok(row, `${p.name} is not credited`);
    assert.equal(row.version, p.version.replace(/^v/, ''), `${p.name} at its version`);
    assert.ok(row.license, `${p.name} has a licence`);
  }
  for (const vendor of readdirSync(join(root, 'server', 'vendor'), { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'composer')) {
    for (const pkg of readdirSync(join(root, 'server', 'vendor', vendor.name))) {
      assert.ok(listed.some(r => r.name === `${vendor.name}/${pkg}`), `server/vendor/${vendor.name}/${pkg} is not credited`);
    }
  }
});

test('holds: every bundle in public/vendor has a credit that names its package list or licence text', () => {
  const about = readFileSync(join(root, 'src', 'apps', 'about.ts'), 'utf8');
  for (const f of readdirSync(join(root, 'public', 'vendor')).filter(n => n.endsWith('.js'))) {
    const stem = f.replace(/\.js$/, '');
    assert.ok(about.includes(`vendor/${stem}-packages.json`) || about.includes(`vendor/${stem}-LICENSE`), `${f} has no credit in About`);
  }
});

// ---- The accounts API, on the real PHP server ----------------------------------------------------------------------------

const noPhp = !hasPhp;
const PORT = 3510;
const BASE = `http://127.0.0.1:${PORT}`;
const TEMP = join(process.env.AUDIT_TMP ?? tmpdir(), 'tomlin-audit3-shell');
mkdirSync(TEMP, { recursive: true });
const data = mkdtempSync(join(existsSync(TEMP) ? TEMP : tmpdir(), 'node-'));
let php: ChildProcess | null = null;
const OWNER_PASS = 'lantern-orchard-harbour-47';
const BOB_PASS = 'bobs-good-pass-99';
let bobId = '';
let ownerId = '';

class Client {
  cookie = '';
  headers: Record<string, string> = {};
  async call(op: string, body?: unknown, solve = true): Promise<{ status: number; json: any; text: string }> {
    const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...this.headers, ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) {
      const [pair] = set.split(';');
      this.cookie = /=deleted$|=$/.test(pair) || /expires=Thu, 01 Jan 1970/i.test(set) || /Max-Age=0/i.test(set) ? '' : pair;
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON: kept as text
    }
    if (op === 'login' && res.status === 428 && solve) {
      const c = await this.call('captcha');
      return this.call(op, { ...(body as object), captchaId: c.json.id, captcha: c.json.answer }, false);
    }
    return { status: res.status, json, text };
  }
  async api(file: string, op: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await fetch(`${BASE}/api/${file}?op=${op}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, json };
  }
  async store(): Promise<number> {
    const res = await fetch(`${BASE}/api/store.php?key=%2F`, { headers: { 'X-Desktop-Store': '1', ...(this.cookie ? { Cookie: this.cookie } : {}) } });
    await res.arrayBuffer();
    return res.status;
  }
  token(): string {
    return this.cookie.split('=')[1] ?? '';
  }
}

const accounts = () => join(data, 'accounts');
const clearBrakes = () => rmSync(join(accounts(), 'throttle.json'), { force: true });
const owner = new Client();

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-d', 'opcache.enable=0', '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'out', 'server/dev-router.php'], {
    cwd: root,
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_TEST_CAPTCHA: '1', DESKTOP_MAIL_LOG: join(data, 'mail.log') },
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(`${BASE}/storage.json`);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  const s = await owner.call('setup', { name: 'sampleowner', display: 'Sample Owner', password: OWNER_PASS });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  ownerId = s.json.user.id;
  const bob = await owner.call('user-create', { name: 'bob', display: 'Bob', next: BOB_PASS, password: OWNER_PASS });
  assert.equal(bob.status, 200, JSON.stringify(bob.json));
  bobId = bob.json.user.id;
});

after(() => {
  php?.kill();
  rmSync(data, { recursive: true, force: true });
});

const wrongTries = async (name: string, n: number, c = new Client()) => {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((await c.call('login', { name, password: `not-it-${i}-at-all` })).status);
  return out;
};

test('holds (rule 4): a name held after five wrong tries stays held when typed in capitals or with spaces round it', { skip: noPhp }, async () => {
  clearBrakes();
  const got = await wrongTries('bob', 5);
  assert.deepEqual(got, [401, 401, 401, 401, 401]);
  for (const name of ['BOB', ' bob ', '\tBob\n']) {
    const r = await new Client().call('login', { name, password: BOB_PASS });
    assert.equal(r.status, 429, `${JSON.stringify(name)}: ${r.status} ${r.text}`);
  }
  clearBrakes();
});

test('holds (rule 4): forwarding headers do not move a held name to a new address', { skip: noPhp }, async () => {
  clearBrakes();
  await wrongTries('bob', 5);
  const c = new Client();
  c.headers = { 'X-Forwarded-For': '203.0.113.9', 'X-Real-IP': '203.0.113.9', Forwarded: 'for=203.0.113.9', 'Client-IP': '203.0.113.9' };
  const r = await c.call('login', { name: 'bob', password: BOB_PASS });
  assert.equal(r.status, 429, r.text);
  clearBrakes();
});

test('holds (rule 4): twenty wrong tries sent at once check at most five passwords', { skip: noPhp }, async () => {
  clearBrakes();
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => new Client().call('login', { name: 'bob', password: `burst-${i}-wrong` }, false)));
  const checked = all.filter(r => r.status === 401).length;
  assert.ok(checked <= 5, `${checked} passwords were checked: ${all.map(r => r.status).join(',')}`);
  clearBrakes();
});

test('holds (rule 4): of wrong tries sent at once, only the first goes without the picture check', { skip: noPhp }, async () => {
  clearBrakes();
  const all = await Promise.all(Array.from({ length: 6 }, (_, i) => new Client().call('login', { name: 'bob', password: `burst-${i}-wrong` }, false)));
  const unasked = all.filter(r => r.status === 401).length;
  clearBrakes();
  assert.ok(unasked <= 1, `${unasked} wrong passwords were checked without the picture: ${all.map(r => r.status).join(',')}`);
});

test('holds (rule 5): signing out ends the session on the server; the same cookie is refused afterwards', { skip: noPhp }, async () => {
  clearBrakes();
  const bob = new Client();
  assert.equal((await bob.call('login', { name: 'bob', password: BOB_PASS })).status, 200);
  const kept = bob.cookie;
  assert.equal(await bob.store(), 404, 'signed in: an empty store');
  assert.equal((await bob.call('logout', {})).status, 200);
  const left = new Client();
  left.cookie = kept;
  assert.equal(await left.store(), 401, 'a page left open is refused');
  assert.equal((await left.call('status')).json.signedIn, false);
  assert.equal((await left.call('sessions')).status, 401);
  assert.ok(!readdirSync(join(accounts(), 'sessions')).includes(createHash('sha256').update(kept.split('=')[1]).digest('hex') + '.json'), 'session file gone');
});

test('holds (rule 2): a person who is not the owner is refused every owner-only action by the server', { skip: noPhp }, async () => {
  clearBrakes();
  const bob = new Client();
  assert.equal((await bob.call('login', { name: 'bob', password: BOB_PASS })).status, 200);
  const frontBefore = (await owner.call('status')).json.front;
  const refused: Array<[string, Promise<{ status: number }>]> = [
    ['users', bob.call('users')],
    ['user-create', bob.call('user-create', { name: 'mallory', next: 'mallory-pass-1234', password: BOB_PASS })],
    ['user-password (owner)', bob.call('user-password', { id: ownerId, next: 'taken-over-pass-55', password: BOB_PASS })],
    ['user-disable (owner)', bob.call('user-disable', { id: ownerId, disabled: true, password: BOB_PASS })],
    ['user-2fa-off (owner)', bob.call('user-2fa-off', { id: ownerId, password: BOB_PASS })],
    ['site-front', bob.call('site-front', { front: frontBefore === 'reader' ? 'signin' : 'reader' })],
    ['chat settings', bob.api('chat.php', 'settings', { vanishDays: 3, password: BOB_PASS })],
    ['apps delete', bob.api('apps.php', 'delete', { id: 'officeprinter', password: BOB_PASS })],
  ];
  for (const [what, p] of refused) assert.equal((await p).status, 403, what);
  assert.equal((await owner.call('status')).json.front, frontBefore, 'the front page is unchanged');
  assert.equal((await owner.call('status')).json.signedIn, true, 'the owner is still signed in');
  // Bob's own lists hold only Bob.
  const sessions = (await bob.call('sessions')).json.sessions as Array<{ id: string }>;
  const ownerFile = createHash('sha256').update(owner.token()).digest('hex').slice(0, 12);
  assert.ok(!sessions.some(s => s.id === ownerFile), 'the owner\'s session is not in Bob\'s list');
  assert.equal((await bob.call('revoke', { id: ownerFile })).json.ended, 0, 'Bob cannot sign the owner out by the id');
  assert.equal(await owner.store() === 401, false, 'the owner is still signed in');
  const history = JSON.stringify((await bob.call('history')).json.history);
  assert.ok(!/owner|sampleowner/i.test(history.replace(/Account created by sampleowner/, '')), `Bob's history shows the owner's events: ${history}`);
  await bob.call('logout', {});
});

test('holds (rule 3): an unknown name and a wrong password get the same status and words', { skip: noPhp }, async () => {
  clearBrakes();
  const a = await new Client().call('login', { name: 'nobody-here', password: 'whatever-pass-1' });
  clearBrakes();
  const b = await new Client().call('login', { name: 'bob', password: 'whatever-pass-1' });
  clearBrakes();
  assert.equal(a.status, b.status);
  assert.equal(a.json.error, b.json.error);
});

test('holds (finder 7): bodies that are not an object, or fields of the wrong type, get a 400 in words, and the next request works', { skip: noPhp }, async () => {
  clearBrakes();
  for (const op of ['login', 'setup', 'unlock-mail', 'recover-start', 'password', 'pin', 'revoke', 'user-create']) {
    for (const body of ['not json at all', 'null', '5', '"text"', '{"name":["a"],"password":{"x":1}}', '{"pin":[1,2,3,4],"id":{"a":1}}']) {
      const r = await owner.call(op, body);
      assert.ok(r.status < 500, `${op} ${body}: ${r.status} ${r.text}`);
      assert.ok(!/[A-Z]:[\\/]|\.php|Stack|#0 /.test(r.text), `${op} ${body} shows a path or stack: ${r.text}`);
    }
  }
  clearBrakes();
  assert.equal((await owner.call('status')).json.signedIn, true);
});

/** Cuts a file in the accounts folder to half its length; returns a way to put it back. */
function cutHalf(path: string): () => void {
  const whole = readFileSync(path);
  writeFileSync(path, whole.subarray(0, Math.max(1, Math.floor(whole.length / 2))));
  return () => writeFileSync(path, whole);
}

test('SHL3-P0-2: a damaged brake file (throttle.json) does not stop everyone signing in', { skip: noPhp }, async () => {
  clearBrakes();
  await wrongTries('nobody-x', 2);
  const path = join(accounts(), 'throttle.json');
  assert.ok(existsSync(path), 'precondition: a brake file');
  const restore = cutHalf(path);
  try {
    const r = await new Client().call('login', { name: 'sampleowner', password: OWNER_PASS });
    assert.equal(r.status, 200, `the owner, with the right password, gets ${r.status}: ${r.text}`);
  } finally {
    restore();
    clearBrakes();
  }
});

test('SHL3-P0-3: a damaged front-page choice (site.json) does not stop the desktop opening for everyone', { skip: noPhp }, async () => {
  assert.equal((await owner.call('site-front', { front: 'signin' })).status, 200);
  const path = join(accounts(), 'site.json');
  const restore = cutHalf(path);
  try {
    const r = await new Client().call('status');
    assert.equal(r.status, 200, `the first request every page makes answers ${r.status}: ${r.text}`);
    const me = await owner.call('status');
    assert.equal(me.status, 200, `the signed-in owner's page gets ${me.status}`);
  } finally {
    restore();
  }
});

test('SHL3-P0-4: a damaged sign-in history file does not stop that person signing in', { skip: noPhp }, async () => {
  clearBrakes();
  const path = join(accounts(), 'history', `${bobId}.json`);
  assert.ok(existsSync(path), 'precondition: Bob has a history');
  const restore = cutHalf(path);
  try {
    const r = await new Client().call('login', { name: 'bob', password: BOB_PASS });
    assert.equal(r.status, 200, `Bob, with the right password, gets ${r.status}: ${r.text}`);
  } finally {
    restore();
    clearBrakes();
  }
});

test('SHL3-P1-4: a damaged picture-check file (captcha.json) does not stop sign-in after one wrong try', { skip: noPhp, todo: 'P1' }, async () => {
  clearBrakes();
  const c = new Client();
  await c.call('captcha');
  const path = join(accounts(), 'captcha.json');
  assert.ok(existsSync(path), 'precondition: a picture-check file');
  const restore = cutHalf(path);
  try {
    await wrongTries('bob', 1, c);
    const r = await c.call('login', { name: 'bob', password: BOB_PASS });
    assert.equal(r.status, 200, `${r.status}: ${r.text}`);
  } finally {
    restore();
    clearBrakes();
  }
});

test('holds: a damaged people file (users.json) never offers the set-up again (anyone could become the owner)', { skip: noPhp }, async () => {
  const path = join(accounts(), 'users.json');
  const restore = cutHalf(path);
  try {
    const st = await new Client().call('status');
    assert.notEqual(st.json?.setup, true, `status offers set-up: ${st.text}`);
    const s = await new Client().call('setup', { name: 'intruder', password: 'intruder-pass-123' });
    assert.notEqual(s.status, 200, 'set-up refused');
  } finally {
    restore();
  }
  assert.equal((await owner.call('status')).json.signedIn, true);
});

test('SHL3-P1-5: a hold dated ahead (a server clock that ran fast once) lasts no longer than the hold itself', { skip: noPhp, todo: 'P1' }, async () => {
  clearBrakes();
  const now = Math.floor(Date.now() / 1000);
  // Five wrong tries for Bob from this address, booked while the clock read a year ahead; the clock is right again now.
  writeFileSync(join(accounts(), 'throttle.json'), JSON.stringify({ ip: {}, name: { 'bob|127.0.0.1': { count: 5, last: now + 365 * 86400, until: now + 365 * 86400 + 3600 } } }));
  const r = await new Client().call('login', { name: 'bob', password: BOB_PASS });
  clearBrakes();
  assert.ok(r.status === 200 || (r.json?.wait ?? 0) <= 3600, `held for ${r.json?.wait} seconds (${Math.round((r.json?.wait ?? 0) / 86400)} days): ${r.text}`);
});
