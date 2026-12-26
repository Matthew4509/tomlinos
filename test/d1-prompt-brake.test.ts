// Memo D1 (W1-P2-4, W22-P2-12, W20-P2-4): a wrong password at a prompt asked while signed in (a PIN, the store, an
// update, adding a person) was charged on the sign-in brake by address too, so a mistyping owner put the picture check
// on everyone else at the same address (a household, an office). Now a prompt charges the name only: guessing at a
// prompt is still held by name, the address count no longer rises, and what is not a guess (no password, a password
// that is not text, the right password with an empty code box) is not charged at all. Sign-in itself is unchanged.
// Needs PHP: set PHP_BIN, or have "php" on the PATH. Run: node --test test/d1-prompt-brake.test.ts
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base32Decode } from '../src/core/totp.ts';
import { hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';

const noPhp = !hasPhp && 'no PHP';
const PW = 'd1-owner-passphrase-river-7';
const PW2 = 'd1-second-passphrase-hill-3';
let BASE = '';
const root = mkdtempSync(join(tmpdir(), 'desktop-d1-'));
let php: ChildProcess | null = null;
const throttle = () => {
  try {
    return readFileSync(join(root, 'accounts', 'throttle.json'), 'utf8');
  } catch {
    return '';
  }
};
const ipTries = () => {
  const t = throttle();
  return t ? Object.values((JSON.parse(t).ip ?? {}) as Record<string, number[]>).reduce((n, l) => n + l.length, 0) : 0;
};

/** One browser: its own cookie. */
function device() {
  let cookie = '';
  return async (op: string, body?: unknown): Promise<{ status: number; data: any }> => {
    const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Desktop-Store': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = (res.headers.get('set-cookie') ?? '').split(';')[0];
    if (set) cookie = set;
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
function codeNow(secret: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', Buffer.from(base32Decode(secret))).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const owner = device();

before(async () => {
  if (noPhp) return;
  ({ proc: php, base: BASE } = await startPhp({ env: { DESKTOP_DATA_DIR: root } }));
  assert.equal((await owner('setup', { name: 'owner', password: PW })).status, 200);
  const made = await owner('user-create', { name: 'second', display: 'Second', next: PW2, password: PW, code: '' });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  rmSync(join(root, 'accounts', 'throttle.json'), { force: true });
});

after(() => {
  php?.kill();
  rmSync(root, { recursive: true, force: true });
});

test('D1: a body with no password, or one that is not text, is refused and charges nothing', { skip: noPhp }, async () => {
  const was = throttle();
  assert.equal((await owner('pin', { pin: '1234' })).status, 403);
  assert.equal((await owner('pin', { password: ['x'], code: '', pin: '1234' })).status, 403);
  assert.equal((await owner('pin', { password: '', code: '', pin: '1234' })).status, 403);
  assert.equal(throttle(), was, 'throttle.json unchanged');
});

test('D1: wrong passwords at a signed-in prompt hold the name, never the address: another person signs in with no picture check', { skip: noPhp }, async () => {
  for (let i = 0; i < 4; i++) assert.equal((await owner('pin', { password: 'not-it', code: '', pin: '1234' })).status, 403);
  assert.equal(ipTries(), 0, 'the address count did not rise');
  // A second person at the same address: no picture check (before, three wrong tries from here asked for one).
  const second = device();
  const signIn = await second('login', { name: 'second', password: PW2 });
  assert.equal(signIn.status, 200, JSON.stringify(signIn.data));
  // The fifth wrong try at the prompt holds the owner's name: even the right password then waits.
  assert.equal((await owner('pin', { password: 'not-it', code: '', pin: '1234' })).status, 403);
  const held = await owner('pin', { password: PW, code: '', pin: '1234' });
  assert.equal(held.status, 429, 'guessing at a prompt is still held by name');
  rmSync(join(root, 'accounts', 'throttle.json'), { force: true });
  assert.equal((await owner('pin', { password: PW, code: '', pin: '1234' })).status, 200);
});

test('D1: the sign-in brake still stops real guessing at sign-in (picture check, then the hold)', { skip: noPhp }, async () => {
  rmSync(join(root, 'accounts', 'throttle.json'), { force: true });
  const stranger = device();
  assert.equal((await stranger('login', { name: 'second', password: 'guess-1' })).status, 401);
  const next = await stranger('login', { name: 'second', password: 'guess-2' });
  assert.equal(next.status, 428, 'the picture check after a wrong sign-in');
  assert.ok(ipTries() >= 1, 'a wrong sign-in still counts on the address');
  rmSync(join(root, 'accounts', 'throttle.json'), { force: true });
});

test('D1: with two-step on, the right password and an empty code box is not charged; a wrong code is', { skip: noPhp }, async () => {
  rmSync(join(root, 'accounts', 'throttle.json'), { force: true });
  const begun = await owner('totp-begin', { password: PW, code: '' });
  assert.equal(begun.status, 200, JSON.stringify(begun.data));
  assert.equal((await owner('totp-enable', { code: codeNow(begun.data.secret) })).status, 200);
  rmSync(join(root, 'accounts', 'throttle.json'), { force: true });
  assert.equal((await owner('pin', { password: PW, code: '', pin: '5678' })).status, 403);
  const names = () => (throttle() ? Object.keys(JSON.parse(throttle()).name ?? {}) : []);
  assert.deepEqual(names(), [], 'an empty code box is not a guess');
  assert.equal((await owner('pin', { password: PW, code: '000001', pin: '5678' })).status, 403);
  assert.equal(names().length, 1, 'a wrong code is a guess at the second step, charged to the name');
  assert.equal(ipTries(), 0, 'and not to the address');
});
