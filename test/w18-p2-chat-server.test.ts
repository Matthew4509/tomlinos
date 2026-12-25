// W18 Chat walk, server P2s: a read mark is kept within the conversation (W18-P2-1), and a "who is online" stamp dated
// ahead of the clock is not believed and is put right by the person's next look (W18-P2-2).
// Needs PHP: set PHP_BIN, or have "php" on the PATH. Run: node --test test/w18-p2-chat-server.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPhp } from './php-server.ts';

const PW = 'w18-p2-owner-passphrase-1';
let BASE = '';
const root = mkdtempSync(join(tmpdir(), 'desktop-w18-p2-'));
let php: ChildProcess;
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

before(async () => {
  ({ proc: php, base: BASE } = await startPhp({ env: { DESKTOP_DATA_DIR: root } }));
  const owner = await auth('setup', { name: 'owner', password: PW });
  who.owner = { cookie: owner.cookie, id: owner.data.user.id };
  for (const n of ['bea', 'cal']) {
    const next = `w18-p2-${n}-copper-meadow-27`;
    const made = await auth('user-create', { name: n, next, password: PW, display: n }, owner.cookie);
    const s = await auth('login', { name: n, password: next });
    who[n] = { cookie: s.cookie, id: made.data.user.id };
  }
  for (const n of ['owner', 'bea', 'cal']) assert.equal((await chat(n, 'state')).status, 200);
});

after(() => {
  php.kill();
  rmSync(root, { recursive: true, force: true });
});

test('W18-P2-1: a read mark past the newest message is kept at the newest, so a later message still counts as unread', async () => {
  const conv = dm(who.owner.id, who.cal.id);
  assert.equal((await chat('owner', 'send', { conv, iv, ct, epoch: 0 })).status, 200);
  assert.equal((await chat('cal', 'read', { conv, id: 1e12 })).status, 200);
  assert.equal((await chat('owner', 'send', { conv, iv, ct, epoch: 0 })).status, 200);
  const st = await chat('cal', 'state');
  assert.equal(st.data.convs[conv].unread, 1);
});

test('W18-P2-1b: a read mark that is not a whole number is refused in words, and nothing is marked', async () => {
  const conv = dm(who.owner.id, who.cal.id);
  for (const id of ['5', { a: 1 }, [3], 1.5, -2, null]) {
    const r = await chat('cal', 'read', { conv, id });
    assert.equal(r.status, 400, `id ${JSON.stringify(id)}: ${r.status}`);
    assert.equal(typeof r.data?.error, 'string');
  }
  assert.equal((await chat('cal', 'state')).data.convs[conv].unread, 1, 'still unread');
});

test('W18-P2-2: a "who is online" stamp a year ahead does not show the person online, and their next look puts it right', async () => {
  await chat('bea', 'state');
  const file = join(root, 'chat', 'presence.json');
  const ahead = Math.floor(Date.now() / 1000) + 365 * 86400;
  const pres = JSON.parse(readFileSync(file, 'utf8'));
  pres[who.bea.id] = ahead;
  writeFileSync(file, JSON.stringify(pres));
  const seen = await chat('owner', 'state');
  assert.equal(seen.data.people.find((p: any) => p.id === who.bea.id).online, false, 'a stamp ahead is not believed');
  await chat('bea', 'state');
  const after = JSON.parse(readFileSync(file, 'utf8'))[who.bea.id];
  assert.ok(after <= Math.floor(Date.now() / 1000) + 5, `Bea's own look puts her stamp right (${after})`);
  assert.equal((await chat('owner', 'state')).data.people.find((p: any) => p.id === who.bea.id).online, true);
});
