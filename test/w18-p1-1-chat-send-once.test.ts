// W18-P1-1, W18-P1-2: a Chat send carries an id, so a retry after a lost answer (or after a 503 that came once the
// message was already kept) is answered with the first send's message and never stored twice. The id is the sender's:
// it is not given to anyone else, and one of the wrong form is refused in words.
// Needs PHP: set PHP_BIN, or have "php" on the PATH. Run: node --test test/w18-p1-1-chat-send-once.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPhp } from './php-server.ts';
import { ChatSendIds } from '../src/apps/chat/session.ts';

const PW = 'w18-p1-owner-passphrase-1';
let BASE = '';
const root = mkdtempSync(join(tmpdir(), 'desktop-w18-p1-'));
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

async function chat(name: string, op: string, body?: unknown, query = ''): Promise<{ status: number; data: any }> {
  const res = await fetch(`${BASE}/api/chat.php?op=${op}${query}`, {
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
const stored = async (name: string, conv: string) => (await chat(name, 'messages', undefined, `&conv=${conv}&after=0`)).data.messages as any[];

before(async () => {
  ({ proc: php, base: BASE } = await startPhp({ env: { DESKTOP_DATA_DIR: root } }));
  const owner = await auth('setup', { name: 'owner', password: PW });
  who.owner = { cookie: owner.cookie, id: owner.data.user.id };
  const next = 'w18-p1-bea-copper-meadow-27';
  const made = await auth('user-create', { name: 'bea', next, password: PW, display: 'bea' }, owner.cookie);
  const s = await auth('login', { name: 'bea', password: next });
  who.bea = { cookie: s.cookie, id: made.data.user.id };
  for (const n of ['owner', 'bea']) assert.equal((await chat(n, 'state')).status, 200);
});

after(() => {
  php.kill();
  rmSync(root, { recursive: true, force: true });
});

test('W18-P1-1: a send tried again with the same id is answered with the first message and kept once', async () => {
  const conv = dm(who.owner.id, who.bea.id);
  const sid = '3f1c8a2e-7b4d-4e1a-9c2b-5d6e7f809a1b';
  const first = await chat('owner', 'send', { conv, iv, ct, epoch: 0, sid });
  assert.equal(first.status, 200);
  const again = await chat('owner', 'send', { conv, iv: 'BBBBBBBBBBBBBBBB', ct, epoch: 0, sid });
  assert.equal(again.status, 200);
  assert.equal(again.data.message.id, first.data.message.id, 'the same message');
  assert.equal((await stored('bea', conv)).length, 1, 'kept once');
  const other = await chat('owner', 'send', { conv, iv, ct, epoch: 0, sid: 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d' });
  assert.notEqual(other.data.message.id, first.data.message.id, 'another id is another message');
  assert.equal((await stored('bea', conv)).length, 2);
  assert.ok((await stored('bea', conv)).every(m => !('sid' in m)), 'the sender\'s ids are not given to the other person');
  assert.ok(!('sid' in again.data.message));
});

test('W18-P1-2: a send whose message was kept before a later write failed (503) is not kept twice when tried again', async () => {
  const conv = dm(who.owner.id, who.bea.id);
  const before = (await stored('bea', conv)).length;
  const reads = join(root, 'chat', 'reads.json');
  rmSync(reads, { force: true });
  mkdirSync(reads); // the read marks cannot be written: the answer is a 503 after the message was kept
  const sid = 'c0ffee00-1111-4222-8333-944455556666';
  const failed = await chat('owner', 'send', { conv, iv, ct, epoch: 0, sid });
  rmSync(reads, { recursive: true, force: true });
  assert.equal(failed.status, 503, `first try: ${failed.status} ${JSON.stringify(failed.data)}`);
  const again = await chat('owner', 'send', { conv, iv, ct, epoch: 0, sid });
  assert.equal(again.status, 200);
  assert.equal((await stored('bea', conv)).length, before + 1, 'kept once');
});

test('W18-P1-1: a send id that is not text of the right form is refused in words, and nothing is kept', async () => {
  const conv = dm(who.owner.id, who.bea.id);
  const before = (await stored('bea', conv)).length;
  for (const sid of [['x'], 12345678, 'short', 'has spaces in it ok?', 'x'.repeat(65)]) {
    const r = await chat('owner', 'send', { conv, iv, ct, epoch: 0, sid });
    assert.equal(r.status, 400, `sid ${JSON.stringify(sid)}: ${r.status}`);
    assert.equal(typeof r.data?.error, 'string');
  }
  assert.equal((await stored('bea', conv)).length, before);
});

test('W18-P1-1: the page gives the same words the same id until they are sent, then a new one', () => {
  const ids = new ChatSendIds();
  const a = ids.idFor('general', 'hello');
  assert.equal(ids.idFor('general', 'hello'), a, 'a retry after a failure');
  assert.notEqual(ids.idFor('general', 'hello there'), a, 'changed words');
  const b = ids.idFor('general', 'hello');
  ids.sent();
  assert.notEqual(ids.idFor('general', 'hello'), b, 'the same words sent again later are a new message');
  assert.match(a, /^[A-Za-z0-9-]{8,64}$/);
});
