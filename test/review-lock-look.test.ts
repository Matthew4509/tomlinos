// Code review T-platform-6: the lock screen's look (default: TOMLIN OS and the person's name; plain: no name at all;
// custom: the person's own words) is one of the person's settings, kept in their own files, which a locked page cannot
// read. With the site's front set to the sign-in, reloading a disguised lock screen therefore showed the logo,
// "TOMLIN OS" and "<name> is signed in": the disguise was gone at the first F5. The page now gives the look to the server
// when it locks; the server keeps it with the lock and says it in the locked status, and the reloaded page draws it.
// Needs PHP for the server part: set PHP_BIN to its path, or have "php" on the PATH.
// Run: node --test test/review-lock-look.test.ts
import { standInDocument, StandInElement } from './dom-stand-in.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';
import type { AuthApi, AuthStatus } from '../src/auth/api.ts';

const noPhp = !hasPhp && 'no PHP';
// 3847: not used by any other test.
const PORT = 3847;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('tomlinos-lock-look-');
const PASS = randomBytes(18).toString('base64url');
let php: ChildProcess | null = null;
let cookie = '';

async function call(op: string, body: unknown = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  // The status is asked for with GET (what a page does at every start); everything else is a POST.
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
    method: op === 'status' ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(op === 'status' ? {} : { body: JSON.stringify(body) }),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, json: await res.json() };
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, [...extFlags('openssl', 'mbstring'), '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models-dir'), DESKTOP_TEST_CAPTCHA: '1', DESKTOP_TOMLIN_LINK: '0' },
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
  const set = await call('setup', { name: 'owner', display: 'Jo Bloggs', password: PASS });
  assert.equal(set.status, 200, JSON.stringify(set.json));
});

after(() => {
  php?.kill();
});

const unlock = async () => assert.equal((await call('unlock', { password: PASS })).status, 200);

test('T-platform-6 server: the look given when locking is kept with the lock and said in the locked status', { skip: noPhp }, async () => {
  const locked = await call('lock', { look: 'plain' });
  assert.equal(locked.json.locked, true);
  assert.equal(locked.json.look, 'plain');
  // What a reload of the page asks first.
  const reload = await call('status');
  assert.equal(reload.json.locked, true);
  assert.equal(reload.json.look, 'plain', 'a reloaded locked page cannot tell it should look plain');
  await unlock();
  const open = await call('status');
  assert.equal(open.json.locked, false);
  assert.equal(open.json.look, undefined, 'the look is only said while locked');
});

test('T-platform-6 server: custom words are kept as plain short text; anything else is not taken', { skip: noPhp }, async () => {
  await call('lock', { look: 'custom', words: { title: '  Payroll \n  portal ', pass: 'Staff code', button: 'x'.repeat(90), user: 7, other: 'kept?' } });
  const reload = await call('status');
  assert.equal(reload.json.look, 'custom');
  assert.deepEqual(reload.json.lockWords, { title: 'Payroll portal', pass: 'Staff code', button: 'x'.repeat(40) });
  await unlock();
  // A look the page does not know, or none (an older page), is the default.
  for (const body of [{ look: 'shout' }, {}, { look: ['plain'] }]) {
    await call('lock', body);
    const s = await call('status');
    assert.equal(s.json.look, 'default', JSON.stringify(body));
    assert.equal(s.json.lockWords, undefined);
    await unlock();
  }
});

// ---- The page drawn after a reload -----------------------------------------------------------------------------------

const page = globalThis as Record<string, unknown>;
page.HTMLElement ??= StandInElement;
const proto = StandInElement.prototype as unknown as Record<string, unknown>;
proto.requestSubmit ??= () => {};
const doc = standInDocument as unknown as Record<string, unknown>;
doc.querySelector ??= (selector: string) => standInDocument.documentElement.querySelector(selector);
const { unlockFirst } = await import('../src/auth/gate.ts');

function reloaded(status: Partial<AuthStatus>): { text: string; title: string } {
  const host = standInDocument.createElement('div');
  standInDocument.body.append(host);
  const user = { id: 'u1', name: 'owner', display: 'Jo Bloggs', pin: true, totp: false } as AuthStatus['user'];
  void unlockFirst(host as unknown as HTMLElement, {} as AuthApi, { signedIn: true, locked: true, front: 'signin', user, ...status } as AuthStatus);
  const text = host.textContent;
  host.remove();
  return { text, title: String((standInDocument as unknown as { title?: string }).title) };
}

test('T-platform-6 page: a plain lock screen reloaded shows no name and no TOMLIN OS', () => {
  const { text, title } = reloaded({ look: 'plain' });
  assert.doesNotMatch(text, /Jo Bloggs|TOMLIN/, text);
  assert.doesNotMatch(title, /TOMLIN/);
  assert.match(text, /Session timed out/);
});

test('T-platform-6 page: a custom lock screen reloaded shows the person\'s own words', () => {
  const { text, title } = reloaded({ look: 'custom', lockWords: { title: 'Payroll portal', pass: 'Staff code', button: 'Go' } });
  assert.doesNotMatch(text, /Jo Bloggs|TOMLIN/, text);
  assert.match(text, /Payroll portal/);
  assert.match(text, /Staff code/);
  assert.equal(title, 'Payroll portal');
});

test('T-platform-6 page: the default look reloaded still shows who is signed in', () => {
  const { text } = reloaded({ look: 'default' });
  assert.match(text, /Jo Bloggs is signed in/);
  assert.match(text, /TOMLIN OS/);
});
