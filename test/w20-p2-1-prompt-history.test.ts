// W20-P2-1: a wrong password, or a wrong two-step code, at a prompt asked while signed in (My account's changes, the
// store, updates) left no line in the sign-in history, so guessing at an unlocked desktop left no trace. It is written
// now, as a wrong sign-in is; repeats fold into one line with a count, and an empty code box is no guess.
// Needs PHP: set PHP_BIN, or have "php" on the PATH. Run: node --test test/w20-p2-1-prompt-history.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base32Decode } from '../src/core/totp.ts';
import { hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';

const noPhp = !hasPhp && 'no PHP';
const PW = 'w20-p2-1-owner-passphrase-4';
let BASE = '';
let cookie = '';
const root = mkdtempSync(join(tmpdir(), 'desktop-w20-p2-1-'));
let php: ChildProcess | null = null;

async function auth(op: string, body?: unknown): Promise<{ status: number; data: any }> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = (res.headers.get('set-cookie') ?? '').split(';')[0];
  if (set) cookie = set;
  return { status: res.status, data: await res.json().catch(() => null) };
}
/** The authenticator's code for now. */
function codeNow(secret: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', Buffer.from(base32Decode(secret))).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const lines = async (event: RegExp) => ((await auth('history')).data.history as { event: string; times?: number }[]).filter(r => event.test(r.event));

before(async () => {
  if (noPhp) return;
  ({ proc: php, base: BASE } = await startPhp({ env: { DESKTOP_DATA_DIR: root } }));
  assert.equal((await auth('setup', { name: 'owner', password: PW })).status, 200);
});

after(() => {
  php?.kill();
  rmSync(root, { recursive: true, force: true });
});

test('W20-P2-1: one wrong current password at a signed-in prompt adds one line; five add one line with "5 times"', { skip: noPhp }, async () => {
  assert.equal((await auth('pin', { password: 'not-it', code: '', pin: '1234' })).status, 403);
  let found = await lines(/^Wrong password while signed in/);
  assert.equal(found.length, 1);
  assert.equal(found[0].times ?? 1, 1);
  for (let i = 0; i < 4; i++) assert.equal((await auth('pin', { password: 'not-it', code: '', pin: '1234' })).status, 403);
  found = await lines(/^Wrong password while signed in/);
  assert.equal(found.length, 1, 'the repeats fold into one line');
  assert.equal(found[0].times, 5);
  // The line holds nothing that was typed.
  assert.ok(!JSON.stringify(found).includes('not-it'));
  // Five wrong tries put the brake on, as at sign-in; it is let off here (its file removed) for the next steps.
  rmSync(join(root, 'accounts', 'throttle.json'), { force: true });
  // The right password changes the PIN and adds no "wrong" line.
  assert.equal((await auth('pin', { password: PW, code: '', pin: '1234' })).status, 200);
  assert.equal((await lines(/^Wrong password while signed in/))[0].times, 5);
});

test('W20-P2-1: with two-step on, a wrong code adds a line; an empty code box does not', { skip: noPhp }, async () => {
  const begun = await auth('totp-begin', { password: PW, code: '' });
  assert.equal(begun.status, 200, JSON.stringify(begun.data));
  assert.equal((await auth('totp-enable', { code: codeNow(begun.data.secret) })).status, 200);
  assert.equal((await auth('pin', { password: PW, code: '', pin: '5678' })).status, 403);
  assert.equal((await lines(/^Wrong two-step code while signed in/)).length, 0, 'an empty box is not a guess');
  assert.equal((await auth('pin', { password: PW, code: '000001', pin: '5678' })).status, 403);
  assert.equal((await lines(/^Wrong two-step code while signed in/)).length, 1);
});
