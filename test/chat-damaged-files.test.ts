// Chat keeps working when a file it can do without is cut short: the "who is online" file, or a conversation between two
// other people that the "vanish after" sweep reads (W18-P0-1, W18-P0-2). Needs PHP: set PHP_BIN, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPhp } from './php-server.ts';

const OWNER_PW = 'chat-damaged-passphrase-1';
let BASE = '';
const root = mkdtempSync(join(tmpdir(), 'desktop-chat-damaged-'));
let php: ChildProcess;
let cookie = '';

async function auth(op: string, body: unknown): Promise<{ cookie: string; data: any }> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, `${op}: ${res.status}`);
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], data: await res.json() };
}

async function call(op: string, body?: unknown): Promise<number> {
  const res = await fetch(`${BASE}/api/chat.php?op=${op}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await res.text();
  return res.status;
}

before(async () => {
  ({ proc: php, base: BASE } = await startPhp({ env: { DESKTOP_DATA_DIR: root } }));
  cookie = (await auth('setup', { name: 'owner', password: OWNER_PW })).cookie;
  assert.equal(await call('state'), 200);
});

after(() => {
  php.kill();
  rmSync(root, { recursive: true, force: true });
});

test('a cut-short "who is online" file is set aside, and Chat still answers (W18-P0-1)', async () => {
  const file = join(root, 'chat', 'presence.json');
  writeFileSync(file, '{"abc": 17');
  assert.equal(await call('state'), 200);
  assert.doesNotThrow(() => JSON.parse(readFileSync(file, 'utf8')), 'started again as a whole file');
  assert.ok(readdirSync(join(root, 'chat')).some((n) => n.startsWith('presence.damaged-')), 'the damaged copy is kept aside');
});

test('a cut-short conversation between two other people does not stop Chat or the owner\'s vanish setting (W18-P0-2)', async () => {
  const other = join(root, 'chat', 'conv-aaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb.json');
  const damaged = '{"next": 3, "messages": [{"id": 1';
  writeFileSync(other, damaged);
  assert.equal(await call('settings', { vanishDays: 7, password: OWNER_PW }), 200, 'the forced sweep skips it');
  const marker = join(root, 'chat', '.swept');
  if (existsSync(marker)) rmSync(marker);
  assert.equal(await call('state'), 200, 'the poll\'s sweep skips it too');
  assert.equal(readFileSync(other, 'utf8'), damaged, 'and the file is left as it was');
  assert.equal(await call('settings', { vanishDays: 0, password: OWNER_PW }), 200);
});
