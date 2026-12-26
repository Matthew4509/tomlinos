// L4: Chat keeps everyone's "read up to here" marks in chat/reads.json. A damaged one gave a 500 on every look for new
// messages, for everyone, until someone mended the file by hand. It is set aside now (kept, as reads.damaged-<time>.json)
// and started again empty, as the "who is online" file already was; one held by another program still says "try again".
// Needs PHP: set PHP_BIN, or have "php" on the PATH. Run: node --test test/l4-chat-reads-damaged.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';

const noPhp = !hasPhp && 'no PHP';
const PW = 'l4-owner-passphrase-copper-9';
let BASE = '';
const root = mkdtempSync(join(tmpdir(), 'desktop-l4-'));
let php: ChildProcess | null = null;
const who: Record<string, { cookie: string; id: string }> = {};
const iv = 'AAAAAAAAAAAAAAAA';
const ct = 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB';

async function auth(op: string, body: unknown, cookie = ''): Promise<{ cookie: string; data: any }> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, `${op}: ${res.status} ${await res.clone().text()}`);
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] || cookie, data: await res.json() };
}

async function chat(name: string, op: string, body?: unknown): Promise<{ status: number; data: any }> {
  const res = await fetch(`${BASE}/api/chat.php?op=${op}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', Cookie: who[name].cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data };
}

const dm = (x: string, y: string) => (x < y ? `dm-${x}-${y}` : `dm-${y}-${x}`);
const reads = () => join(root, 'chat', 'reads.json');
const asides = () => readdirSync(join(root, 'chat')).filter(n => /^reads\.damaged-\d+\.json$/.test(n));

before(async () => {
  if (noPhp) return;
  ({ proc: php, base: BASE } = await startPhp({ env: { DESKTOP_DATA_DIR: root } }));
  const owner = await auth('setup', { name: 'owner', password: PW });
  who.owner = { cookie: owner.cookie, id: owner.data.user.id };
  const next = 'l4-bea-meadow-lantern-31';
  const made = await auth('user-create', { name: 'bea', next, password: PW, display: 'Bea' }, owner.cookie);
  who.bea = { cookie: (await auth('login', { name: 'bea', password: next })).cookie, id: made.data.user.id };
  for (const n of ['owner', 'bea']) assert.equal((await chat(n, 'state')).status, 200);
});

after(() => {
  php?.kill();
  rmSync(root, { recursive: true, force: true });
});

test('L4: a reads.json cut in half is set aside, the look answers 200, and opening the conversation writes a fresh file', { skip: noPhp }, async () => {
  const conv = dm(who.owner.id, who.bea.id);
  assert.equal((await chat('owner', 'send', { conv, iv, ct, epoch: 0 })).status, 200);
  assert.equal((await chat('bea', 'read', { conv, id: 1 })).status, 200);
  const whole = readFileSync(reads(), 'utf8');
  writeFileSync(reads(), whole.slice(0, Math.floor(whole.length / 2)));
  const st = await chat('bea', 'state');
  assert.equal(st.status, 200, JSON.stringify(st.data));
  assert.equal(st.data.convs[conv].unread, 1, 'the old message counts as unread once (never hidden)');
  assert.equal(asides().length, 1, 'the damaged copy is kept');
  assert.equal((await chat('owner', 'state')).status, 200, 'everyone else carries on too');
  assert.equal((await chat('bea', 'read', { conv, id: 1 })).status, 200);
  assert.equal(JSON.parse(readFileSync(reads(), 'utf8'))[who.bea.id][conv], 1);
  assert.equal((await chat('bea', 'state')).data.convs[conv].unread, 0);
  // Sending mends it too.
  writeFileSync(reads(), '{"' + who.bea.id + '":');
  assert.equal((await chat('bea', 'send', { conv, iv, ct, epoch: 0 })).status, 200);
  assert.equal(asides().length, 2);
});

test('L4: marks of the wrong shape (a person\'s marks that are not a list) are set aside too', { skip: noPhp }, async () => {
  writeFileSync(reads(), JSON.stringify({ [who.bea.id]: 'text' }));
  assert.equal((await chat('bea', 'state')).status, 200);
  assert.equal((await chat('bea', 'read', { conv: dm(who.owner.id, who.bea.id), id: 1 })).status, 200);
  assert.equal(asides().length, 3);
});

test('L4: a reads.json that cannot be read just now says "try again", and is not set aside', { skip: noPhp }, async () => {
  rmSync(reads(), { force: true });
  mkdirSync(reads()); // there, but not readable as a file
  const st = await chat('bea', 'state');
  assert.equal(st.status, 503, JSON.stringify(st.data));
  assert.ok(existsSync(reads()));
  assert.equal(asides().length, 3);
  rmSync(reads(), { recursive: true });
});
