// Audit round 4, the Tomlin link's file of links (server/api/tomlin.php, server/lib/jsonfile.php, src/apps/tomlin/link.ts):
// AI4-P0-4 one damaged links.json stopped every link call for every account, and every home PC's poll, with 500 for
// good. Now it is set aside and mended: a link it can no longer prove is no link (its home PC is told 401, as for a
// removed one, and is paired again), the browser is told the record was damaged, and a file that cannot be read just
// now answers 503 "try again" and is never taken for damage.
// AI4-P1-3 a removed account's home PC link kept polling with 200: it is refused now, and the link goes with the account.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HomeLink, type Door, type KeyStore } from '../src/apps/tomlin/link.ts';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3714: not used by any other test.
const PORT = 3714;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-tomlin-links-');
const dir = join(data, 'tomlin');
const file = join(dir, 'links.json');
let php: ChildProcess | undefined;
const people: Record<string, { cookie: string; id: string }> = {};

async function web(who: string, op: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/tomlin.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', Cookie: people[who].cookie }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function home(op: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/tomlin.php?op=${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function auth(op: string, body: unknown, cookie = ''): Promise<{ cookie: string; json: any }> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  assert.equal(res.status, 200, `${op}: ${res.status}`);
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] || cookie, json: await res.json() };
}

/** A live link for `uid` written straight into links.json, as a finished linking leaves it. */
function plant(uid: string, extra: Record<string, unknown> = {}): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  mkdirSync(dir, { recursive: true });
  let links = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  if (Array.isArray(links)) links = {}; // PHP writes an empty map as []
  links[hash] = { uid, name: 'Home PC', id: 'abcdefghijklmnopqrstuv', made: Math.floor(Date.now() / 1000), lastSeen: 0, version: '', live: true, ...extra };
  writeFileSync(file, JSON.stringify(links));
  return { token, hash };
}
const poll = (token: string) => home('poll', { v: 1, token, name: 'Home PC', version: '1.0', wait: 0 });
const asideCopies = () => readdirSync(dir).filter(n => /^links\.damaged-\d+\.json$/.test(n));
const listed = () => (existsSync(file) ? Object.keys(JSON.parse(readFileSync(file, 'utf8'))) : []);

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], { env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models'), DESKTOP_TOMLIN_LINK: '1' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    try {
      await fetch(`${BASE}/storage.json`);
      up = true;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  if (!up) throw new Error('PHP test server did not start');
  const owner = await auth('setup', { name: 'owner', password: 'links-test-passphrase-1' });
  people.owner = { cookie: owner.cookie, id: owner.json.user.id };
  for (const name of ['sam', 'kim']) {
    const made = await auth('user-create', { name, next: `links-${name}-passphrase-2`, password: 'links-test-passphrase-1', display: name }, owner.cookie);
    people[name] = { cookie: (await auth('login', { name, password: `links-${name}-passphrase-2` })).cookie, id: made.json.user.id };
  }
});

after(() => {
  php?.kill();
});

test('AI4-P0-4: a links.json cut in half is set aside, its links are refused like removed ones, and the browser is told why', { skip: noPhp }, async () => {
  const a = plant(people.owner.id);
  const b = plant(people.sam.id);
  assert.equal((await poll(a.token)).status, 200);
  const whole = readFileSync(file);
  const cut = whole.subarray(0, Math.floor(whole.length / 2));
  writeFileSync(file, cut);

  const first = await web('owner', 'links', {});
  assert.equal(first.status, 200, `links answer ${first.status}: ${JSON.stringify(first.json)}`);
  assert.deepEqual(first.json.links, [], 'a link the damaged file cannot prove is not listed');
  assert.equal(typeof first.json.damaged, 'string', 'the browser is told the link file was damaged');
  assert.equal((await web('owner', 'links', {})).status, 200, 'and again: not 500 for good');
  assert.equal((await web('sam', 'links', {})).json.damaged, first.json.damaged, 'every account hears it');

  // Never let in on a link that cannot be proved: refused as an unknown link, so the home PC drops its keys.
  for (const t of [a.token, b.token]) {
    const r = await poll(t);
    assert.equal(r.status, 401, `a link the damaged file cannot prove must be refused: ${r.status}`);
  }
  const copies = asideCopies();
  assert.equal(copies.length, 1, 'the damaged file is kept aside, once');
  assert.deepEqual(readFileSync(join(dir, copies[0])), cut, 'the copy holds the damaged bytes as they were');

  // Pairing again works: a new link is listed and polls.
  const c = plant(people.owner.id);
  assert.equal((await poll(c.token)).status, 200);
  assert.deepEqual((await web('owner', 'links', {})).json.links.map((l: { tokenHash: string }) => l.tokenHash), [c.hash]);
});

test('AI4-P0-4: one entry of another shape is set aside with the file, and the other links go on working', { skip: noPhp }, async () => {
  const good = plant(people.owner.id);
  const bad = plant(people.sam.id, { made: 'yesterday' });
  const had = asideCopies().length;
  const r = await poll(good.token);
  assert.equal(r.status, 200, `the good link still polls: ${r.status} ${JSON.stringify(r.json)}`);
  assert.equal((await poll(bad.token)).status, 401, 'the entry that cannot be proved is refused');
  assert.ok(listed().includes(good.hash) && !listed().includes(bad.hash), 'the good links are written back, the bad one is not');
  assert.equal(asideCopies().length, had + 1, 'the file with the bad entry is kept aside');
  assert.equal((await web('owner', 'links', {})).status, 200);
});

test('AI4-P0-4: a links.json that cannot be read just now answers 503 "try again", and is not taken for damage', { skip: (noPhp || process.platform !== 'win32') && 'needs PHP on Windows (a file held with no sharing)' }, async () => {
  const a = plant(people.owner.id);
  const had = asideCopies().length;
  // The holder says "held" once the file is open; on a busy PC PowerShell can take seconds to start, so a fixed wait
  // could ask before the file was held.
  const holder = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${file}','Open','ReadWrite','None'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep -Milliseconds 2500; $f.Close()`], { stdio: ['ignore', 'pipe', 'ignore'] });
  const gone = new Promise<void>(r => holder.on('exit', () => r()));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the file was not held within 30 s')), 30000);
    holder.stdout!.on('data', (d: Buffer) => { if (d.toString().includes('held')) { clearTimeout(timer); resolve(); } });
    holder.on('exit', () => { clearTimeout(timer); reject(new Error('the holder ended before holding the file')); });
  });
  const p = await poll(a.token);
  const l = await web('owner', 'links', {});
  await gone;
  assert.equal(p.status, 503, `a held file must answer "try again", never 401: ${p.status}`);
  assert.equal(l.status, 503);
  assert.equal(asideCopies().length, had, 'nothing was set aside');
  assert.equal((await poll(a.token)).status, 200, 'the link works again once the file can be read');
});

test('AI4-P1-3: a removed account\'s home PC link is refused, and the link goes with the account', { skip: noPhp }, async () => {
  const k = plant(people.kim.id);
  assert.equal((await poll(k.token)).status, 200);
  await auth('user-delete', { id: people.kim.id, password: 'links-test-passphrase-1' }, people.owner.cookie);
  const r = await poll(k.token);
  assert.equal(r.status, 401, `the link of a removed account still polls: ${r.status}`);
  assert.ok(!listed().includes(k.hash), 'the link is gone from the file');
  assert.equal((await poll(k.token)).status, 401);
});

test('json_set_aside: two damaged copies set aside in one second keep both', { skip: noPhp }, () => {
  const d = tempDir('desktop-set-aside-');
  const code = `require 'server/lib/jsonfile.php'; $p = $argv[1] . '/list.json'; $out = [];
    foreach (['one', 'two', 'three'] as $w) { file_put_contents($p, $w); $out[] = basename((string) json_set_aside($p)); }
    echo json_encode($out);`;
  const r = spawnSync(PHP, ['-d', 'error_log=' + join(d, 'php.log'), '-r', code, d], { encoding: 'utf8' });
  const names = JSON.parse(r.stdout) as string[];
  assert.equal(new Set(names).size, 3, `names: ${r.stdout} ${r.stderr}`);
  for (const n of names) assert.match(n, /^list\.damaged-\d+\.json$/, 'digits only, so the housekeeping still keeps the newest few');
  assert.deepEqual(readdirSync(d).filter(n => n.startsWith('list.damaged-')).map(n => readFileSync(join(d, n), 'utf8')).sort(), ['one', 'three', 'two']);
});

// ---- The desktop's side ----
function keysFor(tokenHash: string): KeyStore & { text: string | null } {
  const u = (b: Buffer) => b.toString('base64url');
  const store: KeyStore & { text: string | null } = {
    text: JSON.stringify({ v: 1, tokenHash, toHome: u(randomBytes(32)), toWeb: u(randomBytes(32)), homeId: 'home-1', homeName: 'Home PC', made: '' }),
    read: async () => store.text,
    write: async t => void (store.text = t),
    remove: async () => void (store.text = null),
  };
  return store;
}

test('AI4-P0-4: the desktop says in plain words that the link record was damaged and the home PC must be paired again', async () => {
  const hash = randomBytes(32).toString('hex');
  const damaged = keysFor(hash);
  const door: Door = async op => (op === 'links' ? { links: [], damaged: '2026-01-01T00:00:00Z' } : { ok: true });
  const said = await new HomeLink(door, damaged).load();
  assert.equal(said.home, null);
  assert.match(said.note, /record of home PC links was damaged/);
  assert.match(said.note, /Pair the home PC again/);
  assert.equal(damaged.text, null, 'the keys of a link that was ended are deleted');

  const removed = keysFor(hash);
  const plain = await new HomeLink(async op => (op === 'links' ? { links: [] } : { ok: true }), removed).load();
  assert.doesNotMatch(plain.note, /damaged/, 'a link removed in the usual way is not said to be damaged');
});
