// A tab of the desktop left open as one person, after another tab of the same browser signed in as someone else: the
// session cookie now names the other person, so the page says whom it was opened for (X-Desktop-User) and the server
// refuses, and does nothing, when that is not the session's person. Requests that send no such header (sign-in, the
// home PC's door, the AI library's model files) are answered as before.
// Against the real PHP server on a throw-away data folder. Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
const PORT = 3703;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-audit4-other-person-');
const PASS = 'copper-meadow-lantern-82';
const BOB_PASS = 'river-stone-harbour-9';
let php: ChildProcess;

type Jar = { c: string };
type Answer = { status: number; json: any; text: string; headers: Headers };

async function call(jar: Jar | null, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(jar?.c ? { Cookie: jar.c } : {}), ...headers },
    body: body === undefined ? undefined : body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body),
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

/** A store commit body (server/lib/store.php store_parse_commit): one put of `data` at `key`, expected new. */
function put(key: string, data: string): Uint8Array {
  const k = Buffer.from(key);
  const head = Buffer.alloc(3);
  head[0] = 1;
  head.writeUInt16LE(k.length, 1);
  const d = Buffer.from(data);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(d.length);
  return new Uint8Array(Buffer.concat([head, k, Buffer.from([0]), len, d]));
}

const owner: Jar = { c: '' };
const bob: Jar = { c: '' };
let ownerId = '';
let bobId = '';
const asOwnerPage = () => ({ 'X-Desktop-User': ownerId });

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models-dir'), DESKTOP_TOMLIN_LINK: '1' },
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
  bobId = made.json.user.id;
  const signed = await call(bob, 'auth.php?op=login', { name: 'bob', password: BOB_PASS });
  assert.equal(signed.status, 200, signed.text);
});

after(() => {
  php?.kill();
});

/** The refusal every route gives a page opened for someone else: 401, its mark, and the plain words. */
function refusedAsOtherPerson(r: Answer, what: string): void {
  assert.equal(r.status, 401, `${what}: ${r.status} ${r.text.slice(0, 200)}`);
  assert.equal(r.json?.reason, 'other-person', `${what}: ${r.text.slice(0, 200)}`);
  assert.equal(r.json?.auth, 'signin', what);
  assert.equal(r.headers.get('x-desktop-refused'), 'other-person', what);
  assert.match(r.json?.error ?? '', /signed in as someone else in another tab/, what);
}

test('OTHER-PERSON: a save from a page opened for another person lands nowhere, and the session\'s person keeps their files', { skip: noPhp }, async () => {
  const key = crypto.randomUUID();
  // Bob's cookie (the browser's session now), the owner's page.
  refusedAsOtherPerson(await call(bob, 'store.php?op=commit', put(key, 'owner unsaved secret'), { ...asOwnerPage(), 'Content-Type': 'application/octet-stream' }), 'commit');
  const bobKeys = await call(bob, 'store.php?op=keys', undefined, { 'X-Desktop-User': bobId });
  assert.equal(bobKeys.status, 200, bobKeys.text);
  assert.ok(!bobKeys.json.keys.includes(key), 'the owner\'s save was written into Bob\'s store');
  const ownerKeys = await call(owner, 'store.php?op=keys', undefined, asOwnerPage());
  assert.equal(ownerKeys.status, 200, ownerKeys.text);
  assert.ok(!ownerKeys.json.keys.includes(key), 'a refused save was written into the owner\'s store');
  // Reads are refused too: the page never lists or opens the other person's files.
  refusedAsOtherPerson(await call(bob, 'store.php?op=keys', undefined, asOwnerPage()), 'keys');
  refusedAsOtherPerson(await call(bob, `store.php?key=${encodeURIComponent('/')}`, undefined, asOwnerPage()), 'get');
});

test('OTHER-PERSON: every route behind the sign-in refuses a page opened for someone else', { skip: noPhp }, async () => {
  const routes: [string, unknown?][] = [
    ['auth.php?op=sessions'], ['auth.php?op=history'], ['auth.php?op=revoke', { id: 'others' }],
    ['chat.php?op=state'], ['chat.php?op=send', { text: 'from the owner\'s tab' }], ['ai.php?op=settings'], ['ai.php?op=chat', {}],
    ['openrouter.php?op=chat', {}], ['mail.php?op=folders', {}], ['calendar.php?op=fetch', { url: 'https://calendar.invalid/a.ics' }],
    ['models.php?op=list'], ['apps.php?op=list'], ['books.php?path=index'], ['tomlin.php?op=links', {}], ['update.php?op=check'],
  ];
  const through: string[] = [];
  for (const [path, body] of routes) {
    const r = await call(bob, path, body, asOwnerPage());
    if (r.status !== 401 || r.json?.reason !== 'other-person') through.push(`${path} ${r.status} ${r.text.slice(0, 80)}`);
  }
  assert.deepEqual(through, []);
});

test('OTHER-PERSON: a stale tab cannot lock, or spend the unlock tries of, the other person\'s session', { skip: noPhp }, async () => {
  refusedAsOtherPerson(await call(bob, 'auth.php?op=lock', {}, asOwnerPage()), 'lock');
  const st = await call(bob, 'auth.php?op=status');
  assert.equal(st.json.signedIn, true);
  assert.ok(!st.json.locked, 'Bob\'s session was locked from the owner\'s tab');
  // Locked by Bob himself: the owner's lock screen guessing PINs is refused before a try is used up.
  assert.equal((await call(bob, 'auth.php?op=lock', {}, { 'X-Desktop-User': bobId })).status, 200);
  for (let i = 0; i < 6; i++) refusedAsOtherPerson(await call(bob, 'auth.php?op=unlock', { pin: '0000' }, asOwnerPage()), 'unlock');
  const still = await call(bob, 'auth.php?op=status');
  assert.equal(still.json.signedIn, true, 'Bob was signed out by the owner\'s tab guessing');
  assert.equal((await call(bob, 'auth.php?op=unlock', { password: BOB_PASS }, { 'X-Desktop-User': bobId })).status, 200);
});

test('OTHER-PERSON: the page\'s own person, and callers that name no one, are answered as before', { skip: noPhp }, async () => {
  assert.equal((await call(owner, 'store.php?op=keys', undefined, asOwnerPage())).status, 200);
  assert.equal((await call(owner, 'store.php?op=keys')).status, 200, 'no header: answered as before');
  assert.equal((await call(owner, 'auth.php?op=sessions', undefined, asOwnerPage())).status, 200);
  // Status answers whoever the session is, so the page can see that someone else signed in.
  const st = await call(bob, 'auth.php?op=status', undefined, asOwnerPage());
  assert.equal(st.status, 200, st.text);
  assert.equal(st.json.user.id, bobId);
  // The home PC's door sends neither the desktop's header nor a person: unchanged (a made-up token is still "no such link").
  const home = await call(null, 'tomlin.php?op=poll', { v: 1, token: 'x'.repeat(43) }, { 'X-Desktop-Store': '' });
  assert.notEqual(home.json?.reason, 'other-person', home.text);
  // A forged or signed-out cookie is still "signed out", whatever person the page names.
  const out = await call({ c: '' }, 'store.php?op=keys', undefined, asOwnerPage());
  assert.equal(out.status, 401);
  assert.equal(out.json?.reason, undefined);
});
