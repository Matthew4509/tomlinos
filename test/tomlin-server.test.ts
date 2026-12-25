// The mailbox between a browser and a home PC (server/api/tomlin.php) against the real PHP server on a throw-away data
// folder: every op, who may use it, the statuses, the limits, and that nothing secret is kept. The home PC's side is
// played by test/tomlin-home.ts (the spec made a second time with Node's own crypto).
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { codeKeys, joinCodes, newCode as oneCode, sealRequest, webAsk, webFinish, type LinkKeys } from '../src/apps/tomlin/crypto.ts';

/** The joined code of a linking: the browser's code, then the home PC's. */
const newCode = (): string => joinCodes(oneCode(), oneCode());
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';
import { specAnswer, specCodeKeys, specOpen, specSeal, u } from './tomlin-home.ts';

const specOpenText = (key: Uint8Array, box: string, aad: string): string => JSON.parse(specOpen(key, box, aad) ?? '{}')?.data?.text ?? '';

const noPhp = !hasPhp && 'no PHP';
// 3771: not used by any other test.
const PORT = 3771;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-tomlin-server-');
let php: ChildProcess;
const cookies: Record<string, string> = {};

/** The browser's page asking (signed in as `who`; '' for nobody). */
async function web(who: string, op: string, body: unknown, headers: Record<string, string> = { 'X-Desktop-Store': '1' }): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/tomlin.php?op=${op}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', ...(who ? { Cookie: cookies[who] } : {}) }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** The home PC asking: JSON only, no cookie, none of the page's headers. */
async function home(op: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/tomlin.php?op=${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** The tries at pair-ask and pair-answer are counted per address: forgotten between tests that are not about them. */
const forgetTries = () => { rmSync(join(data, 'accounts', 'rates.json'), { force: true }); rmSync(join(data, 'accounts', 'rates-address.json'), { force: true }); };

/** A whole linking: the browser opens, the home PC answers, the browser checks and confirms. */
async function linked(who = 'owner'): Promise<{ keys: LinkKeys; token: string; pairId: string }> {
  forgetTries();
  const code = newCode();
  const c = await codeKeys(code);
  const { ask, priv } = await webAsk(c, 'Sam at example.com');
  assert.equal((await web(who, 'open', { v: 1, pairId: c.pairId, ask })).status, 200);
  const s = specCodeKeys(code);
  const got = await home('pair-ask', { v: 1, pairId: s.pairId });
  const made = specAnswer(s, got.json.ask, { id: 'home-id-0001', name: 'Workshop PC' })!;
  assert.equal((await home('pair-answer', { v: 1, pairId: s.pairId, answer: made.answer })).status, 200);
  const done = await webFinish(c, ask, priv, (await web(who, 'pairing', { pairId: c.pairId })).json.answer);
  assert.equal((await web(who, 'confirm', { pairId: c.pairId, ok: true })).status, 200);
  return { keys: done.keys, token: made.keys.token, pairId: c.pairId };
}

const poll = (token: string) => home('poll', { v: 1, token, name: 'Workshop PC', version: '2.1.18', wait: 20 });

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], { env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_TOMLIN_LINK: '1' }, stdio: 'ignore' });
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
  const auth = async (op: string, body: unknown, cookie = '') => {
    const res = await fetch(`${BASE}/api/auth.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    assert.equal(res.status, 200, `${op}: ${res.status}`);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] || cookie;
  };
  cookies.owner = await auth('setup', { name: 'owner', password: 'tomlin-test-passphrase-1' });
  await auth('user-create', { name: 'sam', next: 'tomlin-test-passphrase-2', password: 'tomlin-test-passphrase-1', display: 'Sam' }, cookies.owner);
  cookies.sam = await auth('login', { name: 'sam', password: 'tomlin-test-passphrase-2' });
});

after(() => {
  php?.kill();
  held?.kill();
});

// ---- A held poll: a second PHP server on the same data folder, as a real host answers several calls at once ----
// 3773: not used by any other test. The home PC asks this one; the browser keeps asking the first.
const HELD = 'http://127.0.0.1:3773';
let held: ChildProcess | undefined;
async function heldPoll(token: string, wait: number): Promise<{ status: number; json: any; ms: number }> {
  const from = Date.now();
  const res = await fetch(`${HELD}/api/tomlin.php?op=poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 1, token, name: 'Workshop PC', version: '2.1.18', wait }) });
  return { status: res.status, json: await res.json().catch(() => null), ms: Date.now() - from };
}

test('a held poll: a request reaches the home PC the moment it is asked, not at its next look', { skip: noPhp }, async () => {
  await portFree(3773);
  held = spawn(PHP, ['-S', '127.0.0.1:3773', '-t', 'public', 'server/dev-router.php'], { env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_TOMLIN_LINK: '1', DESKTOP_TOMLIN_HOLD: '20' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${HELD}/storage.json`);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  const { keys, token } = await linked();
  const tokenHash = keys.tokenHash;
  // Nothing waiting: held for the "wait" the home PC gave, then answered with nothing. No wait asked: at once.
  const empty = await heldPoll(token, 2);
  assert.deepEqual(empty.json, { requests: [], next: 0 }, 'after a held call the home PC asks again at once, so one is always waiting');
  assert.ok(empty.ms >= 1800 && empty.ms < 3500, `held about two seconds: ${empty.ms}`);
  const unheld = await heldPoll(token, 0);
  assert.ok(unheld.ms < 1000);
  assert.equal(unheld.json.next, 1, 'a call that was not held and found nothing is never answered with 0');
  // A request asked while the call is held: handed over within a moment, however long the wait still had to run.
  const waiting = heldPoll(token, 20);
  await new Promise(r => setTimeout(r, 700));
  const q = await sealRequest(keys, 'status', {});
  const asked = Date.now();
  assert.equal((await web('owner', 'ask', { tokenHash, id: q.id, box: q.box })).status, 200);
  const got = await waiting;
  assert.deepEqual(got.json.requests, [{ id: q.id, box: q.box }]);
  assert.equal(got.json.next, 0);
  assert.ok(Date.now() - asked < 1000, `the held call answered ${Date.now() - asked} ms after the request was asked`);
  // Two requests within the same second (a chat sent straight after another answer): the second is heard of as
  // quickly as the first, not at the next two-second look.
  for (let i = 0; i < 3; i++) {
    const again = heldPoll(token, 20);
    await new Promise(r => setTimeout(r, 250));
    const qn = await sealRequest(keys, 'status', {});
    const from = Date.now();
    assert.equal((await web('owner', 'ask', { tokenHash, id: qn.id, box: qn.box })).status, 200);
    assert.equal((await again).json.requests[0].id, qn.id);
    assert.ok(Date.now() - from < 1000, `request ${i + 2} reached the held call in ${Date.now() - from} ms`);
  }
  // One already waiting when the call comes: at once.
  const q2 = await sealRequest(keys, 'status', {});
  assert.equal((await web('owner', 'ask', { tokenHash, id: q2.id, box: q2.box })).status, 200);
  const second = await heldPoll(token, 20);
  assert.equal(second.json.requests.length, 1);
  assert.equal(second.json.next, 0);
  assert.ok(second.ms < 1000);
  // The link removed in the browser while a call is held: 401 within a couple of seconds, not when the wait is up.
  const last = heldPoll(token, 20);
  await new Promise(r => setTimeout(r, 300));
  assert.equal((await web('owner', 'remove', { tokenHash })).status, 200);
  const gone = await last;
  assert.equal(gone.status, 401);
  assert.ok(gone.ms < 4000, `told in ${gone.ms} ms`);
});

test('who may ask: the browser\'s ops need a signed-in page, the home PC\'s need neither, and only POST is taken', { skip: noPhp }, async () => {
  for (const op of ['open', 'pairing', 'confirm', 'links', 'remove', 'ask', 'answers']) {
    assert.equal((await web('', op, {})).status, 401, `${op} signed out`);
    assert.equal((await web('owner', op, {}, {})).status, 400, `${op} without the page's header`);
    assert.equal((await web('owner', op, { token: 'x'.repeat(43) })).status, 400, `${op} never takes a token`);
  }
  // A locked screen is not a signed-in page at work.
  const lock = await fetch(`${BASE}/api/auth.php?op=lock`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', Cookie: cookies.sam }, body: '{}' });
  assert.equal(lock.status, 200);
  assert.equal((await web('sam', 'links', {})).status, 423);
  const unlock = await fetch(`${BASE}/api/auth.php?op=unlock`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', Cookie: cookies.sam }, body: JSON.stringify({ password: 'tomlin-test-passphrase-2', code: '' }) });
  assert.equal(unlock.status, 200);
  assert.deepEqual((await web('sam', 'links', {})).json, { links: [] });

  forgetTries();
  assert.equal((await home('pair-ask', { v: 1, pairId: 'A'.repeat(22) })).status, 404, 'no such pairId');
  assert.equal((await home('pair-ask', { v: 2, pairId: 'A'.repeat(22) })).status, 400);
  assert.equal((await home('pair-ask', { v: 1, pairId: 'short' })).status, 400);
  assert.equal((await home('poll', { v: 1, token: 'A'.repeat(43), name: 'Workshop PC', version: '1', wait: 20 })).status, 401, 'an unknown token');
  assert.equal((await home('poll', { v: 1, token: 'short' })).status, 400);
  assert.equal((await home('answer', { v: 1, token: 'A'.repeat(43), id: 'a'.repeat(16), n: 0, box: 'b'.repeat(40), done: true })).status, 401);
  assert.equal((await home('bye', { v: 1, token: 'A'.repeat(43) })).status, 401);
  assert.equal((await home('nonsense', {})).status, 400);
  const get = await fetch(`${BASE}/api/tomlin.php?op=pair-ask`);
  assert.equal(get.status, 400);
  assert.equal(typeof (await get.json()).error, 'string');
  // Another site's page cannot use the home PC's doors through a visitor's browser.
  const cross = await fetch(`${BASE}/api/tomlin.php?op=pair-ask`, { method: 'POST', headers: { 'content-type': 'application/json', Origin: 'https://elsewhere.example' }, body: '{}' });
  assert.equal(cross.status, 403);
  forgetTries();
});

test('linking: open, pair-ask, one answer only, 409 until the browser confirms, then live', { skip: noPhp }, async () => {
  forgetTries();
  const code = newCode();
  const c = await codeKeys(code);
  const { ask, priv } = await webAsk(c, 'Sam at example.com');
  assert.equal((await web('owner', 'open', { v: 1, pairId: c.pairId, ask: { ...ask, name: 'a|b' } })).status, 400, 'a name with a bar');
  assert.equal((await web('owner', 'open', { v: 1, pairId: c.pairId, ask: { ...ask, pub: 'x' } })).status, 400);
  const opened = await web('owner', 'open', { v: 1, pairId: c.pairId, ask });
  assert.equal(opened.status, 200);
  assert.equal(opened.json.ok, true);
  const left = Date.parse(opened.json.expires) - Date.now();
  assert.ok(left > 590_000 && left < 610_000, 'the code lasts ten minutes');
  assert.deepEqual((await web('owner', 'pairing', { pairId: c.pairId })).json, { answer: null });
  assert.equal((await web('sam', 'pairing', { pairId: c.pairId })).status, 404, 'someone else\'s linking is not there for them');
  assert.equal((await web('sam', 'confirm', { pairId: c.pairId, ok: false })).status, 404);
  assert.equal((await web('owner', 'confirm', { pairId: c.pairId, ok: true })).status, 400, 'nothing to confirm before the home PC answers');

  // The home PC, knowing only the code.
  const s = specCodeKeys(code);
  const got = await home('pair-ask', { v: 1, pairId: s.pairId });
  assert.equal(got.status, 200);
  assert.deepEqual(got.json.ask, ask);
  const made = specAnswer(s, got.json.ask, { id: 'home-id-0001', name: 'Workshop PC' })!;
  assert.equal((await home('pair-answer', { v: 1, pairId: s.pairId, answer: { ...made.answer, tokenHash: 'nope' } })).status, 400);
  assert.equal((await home('pair-answer', { v: 1, pairId: s.pairId, answer: made.answer })).status, 200);
  // The first answer is the only one taken, and the code is dead after it.
  const second = specAnswer(s, got.json.ask, { id: 'home-id-0002', name: 'Someone else' })!;
  assert.equal((await home('pair-answer', { v: 1, pairId: s.pairId, answer: second.answer })).status, 404);
  assert.equal((await home('pair-ask', { v: 1, pairId: s.pairId })).status, 404);

  // Not confirmed yet: the home PC's poll gets 409, and the link is not listed or usable.
  const early = await poll(made.keys.token);
  assert.equal(early.status, 409);
  assert.ok(early.json.next >= 1);
  assert.deepEqual((await web('owner', 'links', {})).json.links, []);
  assert.equal((await poll(second.keys.token)).status, 401, 'the answer not taken made no link');

  const answer = (await web('owner', 'pairing', { pairId: c.pairId })).json.answer;
  assert.deepEqual(answer, made.answer);
  const done = await webFinish(c, ask, priv, answer);
  assert.equal(done.keys.tokenHash, made.keys.tokenHash);
  assert.deepEqual((await web('owner', 'confirm', { pairId: c.pairId, ok: true })).json, { ok: true });
  assert.equal((await web('owner', 'pairing', { pairId: c.pairId })).status, 404, 'the linking is over');

  const first = await poll(made.keys.token);
  assert.equal(first.status, 200);
  assert.deepEqual(first.json.requests, []);
  assert.equal(first.json.next, 1, 'nothing waiting and not held (this test server holds nothing): a second, never 0');
  assert.equal((await home('poll', { v: 1, token: made.keys.token, name: 'a|b', version: '1', wait: 20 })).status, 400);
  const links = (await web('owner', 'links', {})).json.links;
  assert.equal(links.length, 1);
  assert.deepEqual({ ...links[0], made: '', lastSeen: '' }, { tokenHash: made.keys.tokenHash, name: 'Workshop PC', id: 'home-id-0001', made: '', lastSeen: '', version: '2.1.18' });
  assert.ok(Math.abs(Date.parse(links[0].lastSeen) - Date.now()) < 60_000);
  assert.deepEqual((await web('sam', 'links', {})).json.links, [], 'a link is its own account\'s');

  // What the server keeps: public halves, sealed boxes and hashes. Never the code, the token or a key.
  const kept = readdirSync(join(data, 'tomlin')).map(f => readFileSync(join(data, 'tomlin', f), 'utf8')).join('\n');
  for (const secret of [code, made.keys.token, u(made.keys.toHome), u(made.keys.toWeb), u(s.root), u(s.macKey)]) assert.ok(!kept.includes(secret), 'a secret is in the server\'s files');
  assert.ok(kept.includes(made.keys.tokenHash));

  assert.deepEqual((await web('owner', 'remove', { tokenHash: made.keys.tokenHash })).json, { ok: true });
});

test('refused by the browser, replaced, run out: the code is dead and no link is left', { skip: noPhp }, async () => {
  forgetTries();
  // The answer's mac was wrong: confirm with ok false deletes the link the answer made.
  const a = specCodeKeys(newCode());
  const askA = { v: 1, pub: 'A'.repeat(87), nonce: 'B'.repeat(22), name: 'Sam', mac: 'C'.repeat(43) };
  assert.equal((await web('owner', 'open', { v: 1, pairId: a.pairId, ask: askA })).status, 200);
  const answer = { v: 1, pub: 'D'.repeat(87), id: 'home-id-0001', name: 'Workshop PC', tokenHash: 'ab'.repeat(32), mac: 'E'.repeat(43) };
  assert.equal((await home('pair-answer', { v: 1, pairId: a.pairId, answer })).status, 200);
  assert.deepEqual((await web('owner', 'confirm', { pairId: a.pairId, ok: false })).json, { ok: true });
  assert.equal((await web('owner', 'pairing', { pairId: a.pairId })).status, 404);
  assert.ok(!readFileSync(join(data, 'tomlin', 'links.json'), 'utf8').includes('ab'.repeat(32)), 'the refused link is gone');

  // One linking open per account: a new one replaces the old, whose code stops working.
  const b = specCodeKeys(newCode());
  const c = specCodeKeys(newCode());
  assert.equal((await web('owner', 'open', { v: 1, pairId: b.pairId, ask: askA })).status, 200);
  assert.equal((await web('owner', 'open', { v: 1, pairId: c.pairId, ask: askA })).status, 200);
  assert.equal((await home('pair-ask', { v: 1, pairId: b.pairId })).status, 404);
  assert.equal((await home('pair-ask', { v: 1, pairId: c.pairId })).status, 200);
  // Someone else's linking keeps going beside it, and cannot be taken over with the same pairId.
  const d = specCodeKeys(newCode());
  assert.equal((await web('sam', 'open', { v: 1, pairId: d.pairId, ask: askA })).status, 200);
  assert.equal((await web('owner', 'open', { v: 1, pairId: d.pairId, ask: askA })).status, 400);
  assert.equal((await home('pair-ask', { v: 1, pairId: d.pairId })).status, 200);
  // The window with the code was closed: the code is dead at once.
  assert.equal((await web('sam', 'confirm', { pairId: d.pairId, ok: false })).status, 200);
  assert.equal((await home('pair-ask', { v: 1, pairId: d.pairId })).status, 404);

  // Ten minutes on (the file's time moved back), the code has run out for both ends.
  const file = join(data, 'tomlin', 'pairings.json');
  const pairings = JSON.parse(readFileSync(file, 'utf8'));
  pairings[c.pairId].expires = Math.floor(Date.now() / 1000) - 1;
  writeFileSync(file, JSON.stringify(pairings));
  assert.equal((await home('pair-ask', { v: 1, pairId: c.pairId })).status, 404);
  assert.equal((await web('owner', 'pairing', { pairId: c.pairId })).status, 404);
});

test('a stranger gets ten tries at the pairing doors per ten minutes, across both, then 429 with how long to wait', { skip: noPhp }, async () => {
  forgetTries();
  for (let i = 0; i < 10; i++) {
    const r = await home(i % 2 ? 'pair-answer' : 'pair-ask', { v: 1, pairId: 'A'.repeat(22) });
    assert.notEqual(r.status, 429, `try ${i + 1}`);
  }
  for (const op of ['pair-ask', 'pair-answer']) {
    const r = await home(op, { v: 1, pairId: 'A'.repeat(22) });
    assert.equal(r.status, 429);
    assert.ok(r.json.next > 0 && r.json.next <= 600);
    assert.equal(typeof r.json.error, 'string');
  }
  // The brake is on those two doors only: a linked home PC keeps working.
  assert.equal((await home('poll', { v: 1, token: 'A'.repeat(43), name: 'Workshop PC', version: '1', wait: 20 })).status, 401);
  forgetTries();
});

test('requests and answers: handed out once, parts in order, dropped once the browser has them', { skip: noPhp }, async () => {
  const { keys, token } = await linked();
  const tokenHash = keys.tokenHash;
  const q = await sealRequest(keys, 'chat', { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal((await web('owner', 'ask', { tokenHash, id: 'x'.repeat(16), box: q.box })).status, 400, 'the id must be the box\'s own');
  assert.equal((await web('sam', 'ask', { tokenHash, id: q.id, box: q.box })).status, 401, 'not their link');
  assert.equal((await web('sam', 'answers', { tokenHash, id: q.id, after: -1 })).status, 401);
  assert.deepEqual((await web('owner', 'ask', { tokenHash, id: q.id, box: q.box })).json, { ok: true });
  assert.equal((await web('owner', 'ask', { tokenHash, id: q.id, box: q.box })).status, 400, 'the same request twice');
  assert.deepEqual((await web('owner', 'answers', { tokenHash, id: q.id, after: -1 })).json, { parts: [], taken: false, gone: false });
  // An answer before the request was handed out is not taken.
  const part = (n: number, text: string) => specSeal(keys.toWeb, JSON.stringify({ event: 'text', data: { text } }), `answer|${q.id}|${n}`);
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 0, box: part(0, 'early'), done: false })).status, 400);

  const got = await poll(token);
  assert.deepEqual(got.json.requests, [{ id: q.id, box: q.box }]);
  assert.equal(got.json.next, 0, 'a call that handed out a request: the home PC asks again at once');
  const after = await poll(token);
  assert.deepEqual(after.json.requests, [], 'a request is handed out once');
  assert.equal(after.json.next, 1, 'and with nothing to hand out it is a second again');
  assert.ok(!readFileSync(join(data, 'tomlin', `box-${tokenHash}.json`), 'utf8').includes(q.box), 'a request handed out is no longer kept');

  // Parts may arrive out of order; one sent twice is taken once.
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 1, box: part(1, 'B'), done: false })).status, 200);
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 0, box: part(0, 'A'), done: false })).status, 200);
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 0, box: part(0, 'A again'), done: false })).status, 200);
  assert.equal((await home('answer', { v: 1, token, id: 'y'.repeat(16), n: 0, box: part(0, 'A'), done: true })).status, 400, 'no such request');
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: -1, box: part(0, 'A'), done: true })).status, 400);
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 2, box: part(2, 'C') })).status, 400, 'done is missing');
  let a = (await web('owner', 'answers', { tokenHash, id: q.id, after: -1 })).json;
  assert.equal(a.taken, true);
  assert.deepEqual(a.parts.map((p: any) => [p.n, p.done]), [[0, false], [1, false]]);
  assert.equal(specOpenText(keys.toWeb, a.parts[1].box, `answer|${q.id}|1`), 'B', 'boxes come back as they were sent');
  assert.equal(specOpenText(keys.toWeb, a.parts[0].box, `answer|${q.id}|0`), 'A', 'and the first one sent for a place is the one kept');
  a = (await web('owner', 'answers', { tokenHash, id: q.id, after: 0 })).json;
  assert.deepEqual(a.parts.map((p: any) => p.n), [1]);
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 2, box: part(2, 'end'), done: true })).status, 200);
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 3, box: part(3, 'late'), done: false })).status, 400, 'the answer has ended');
  a = (await web('owner', 'answers', { tokenHash, id: q.id, after: 1 })).json;
  assert.deepEqual(a.parts.map((p: any) => [p.n, p.done]), [[2, true]]);
  const kept = JSON.parse(readFileSync(join(data, 'tomlin', `box-${tokenHash}.json`), 'utf8'));
  assert.deepEqual(kept.requests[q.id].parts.map((p: any) => p.n), [2], 'the parts the browser has are not kept');
  assert.equal((await web('owner', 'answers', { tokenHash, id: q.id, after: 'x' })).status, 400);
  assert.deepEqual((await web('owner', 'answers', { tokenHash, id: 'z'.repeat(16), after: -1 })).json, { parts: [], taken: false, gone: true });

  assert.equal((await web('owner', 'remove', { tokenHash })).status, 200);
});

test('limits: box sizes, twenty requests waiting, a request never collected is dropped after two minutes', { skip: noPhp }, async () => {
  const { keys, token } = await linked();
  const tokenHash = keys.tokenHash;
  const box = (len: number, start: string) => start + 'A'.repeat(len - start.length);
  // A request's box: 262,144 characters at most.
  assert.equal((await web('owner', 'ask', { tokenHash, id: 'big0'.repeat(4), box: box(262_145, 'big0'.repeat(4)) })).status, 400);
  assert.equal((await web('owner', 'ask', { tokenHash, id: 'big1'.repeat(4), box: box(262_144, 'big1'.repeat(4)) })).status, 200);
  const first = await poll(token);
  assert.equal(first.json.requests[0].box.length, 262_144);
  // An answer's box: 87,400 characters at most.
  const id = 'big1'.repeat(4);
  assert.equal((await home('answer', { v: 1, token, id, n: 0, box: 'B'.repeat(87_401), done: false })).status, 400);
  assert.equal((await home('answer', { v: 1, token, id, n: 0, box: 'B'.repeat(87_400), done: true })).status, 200);
  assert.equal((await web('owner', 'answers', { tokenHash, id, after: -1 })).json.parts[0].box.length, 87_400);

  // Twenty waiting; the twenty-first is refused until the home PC collects.
  const idOf = (i: number) => `wait${String(i).padStart(4, '0')}`.repeat(2);
  for (let i = 0; i < 20; i++) assert.equal((await web('owner', 'ask', { tokenHash, id: idOf(i), box: box(60, idOf(i)) })).status, 200, `request ${i + 1}`);
  const over = await web('owner', 'ask', { tokenHash, id: idOf(20), box: box(60, idOf(20)) });
  assert.equal(over.status, 429);
  assert.ok(over.json.next > 0);

  // Two minutes on with the home PC not asking: the requests are dropped, and the browser is told.
  const file = join(data, 'tomlin', `box-${tokenHash}.json`);
  const kept = JSON.parse(readFileSync(file, 'utf8'));
  for (const r of Object.values<any>(kept.requests)) if (!r.taken) r.at -= 121;
  writeFileSync(file, JSON.stringify(kept));
  assert.deepEqual((await web('owner', 'answers', { tokenHash, id: idOf(3), after: -1 })).json, { parts: [], taken: false, gone: true });
  assert.deepEqual((await poll(token)).json.requests, [], 'a dropped request is never handed out');
  assert.equal((await web('owner', 'ask', { tokenHash, id: idOf(20), box: box(60, idOf(20)) })).status, 200, 'and there is room again');

  // Answers are kept ten minutes after their last part.
  const again = JSON.parse(readFileSync(file, 'utf8'));
  again.requests[id].last -= 601;
  writeFileSync(file, JSON.stringify(again));
  assert.equal((await web('owner', 'answers', { tokenHash, id, after: -1 })).json.gone, true);

  // With the browser not asking for minutes, the home PC still looks every second here: on this computer's own test
  // server a call cannot be held, so how often it looks is how long a request waits (five seconds was far too long).
  assert.equal((await poll(token)).json.next, 0, 'the request asked a moment ago is handed out: ask again at once');
  const idle = JSON.parse(readFileSync(file, 'utf8'));
  idle.web -= 300;
  writeFileSync(file, JSON.stringify(idle));
  const quick = Date.now();
  assert.equal((await poll(token)).json.next, 1);
  assert.ok(Date.now() - quick < 1500, 'and the call is not held here');
  assert.equal((await web('owner', 'remove', { tokenHash })).status, 200);
});

test('B8: past the 5,000 parts an answer may have, the part that ends it is still taken (and only that one)', { skip: noPhp }, async () => {
  const { keys, token } = await linked();
  const tokenHash = keys.tokenHash;
  const q = await sealRequest(keys, 'chat', { messages: [{ role: 'user', content: 'go' }] });
  assert.equal((await web('owner', 'ask', { tokenHash, id: q.id, box: q.box })).status, 200);
  assert.equal((await poll(token)).json.requests.length, 1);
  const part = (n: number, event: string) => specSeal(keys.toWeb, JSON.stringify({ event, data: {} }), `answer|${q.id}|${n}`);
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 0, box: part(0, 'text'), done: false })).status, 200);
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 5000, box: part(5000, 'text'), done: false })).status, 400, 'a part past the most is refused');
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 5064, box: part(5064, 'end'), done: true })).status, 400, 'even an ending one far past it');
  assert.equal((await home('answer', { v: 1, token, id: q.id, n: 5001, box: part(5001, 'end'), done: true })).status, 200, 'the part that ends it is taken');
  const a = (await web('owner', 'answers', { tokenHash, id: q.id, after: -1 })).json;
  assert.deepEqual(a.parts.map((p: any) => [p.n, p.done]), [[0, false], [5001, true]]);
  assert.equal((await web('owner', 'remove', { tokenHash })).status, 200);
});

test('ending a link: removed in the browser the home PC gets 401; "bye" from the home PC deletes it too', { skip: noPhp }, async () => {
  const one = await linked();
  assert.equal((await web('sam', 'remove', { tokenHash: one.keys.tokenHash })).status, 200, 'someone else\'s remove changes nothing');
  assert.equal((await poll(one.token)).status, 200);
  const q = await sealRequest(one.keys, 'status', {});
  assert.equal((await web('owner', 'ask', { tokenHash: one.keys.tokenHash, id: q.id, box: q.box })).status, 200);
  assert.deepEqual((await web('owner', 'remove', { tokenHash: one.keys.tokenHash })).json, { ok: true });
  assert.equal((await poll(one.token)).status, 401);
  assert.equal((await home('answer', { v: 1, token: one.token, id: q.id, n: 0, box: 'b'.repeat(40), done: true })).status, 401);
  assert.equal((await home('bye', { v: 1, token: one.token })).status, 401);
  assert.equal((await web('owner', 'ask', { tokenHash: one.keys.tokenHash, id: q.id, box: q.box })).status, 401);
  assert.equal((await web('owner', 'answers', { tokenHash: one.keys.tokenHash, id: q.id, after: -1 })).status, 401);
  assert.ok(!existsSync(join(data, 'tomlin', `box-${one.keys.tokenHash}.json`)), 'its mailbox went with it');
  assert.ok(!existsSync(join(data, 'tomlin', `mark-${one.keys.tokenHash}.txt`)));
  assert.deepEqual((await web('owner', 'remove', { tokenHash: one.keys.tokenHash })).json, { ok: true }, 'removing again is fine');
  assert.equal((await web('owner', 'remove', { tokenHash: 'nope' })).status, 400);

  const two = await linked();
  assert.equal((await web('owner', 'links', {})).json.links.length, 1);
  assert.deepEqual((await home('bye', { v: 1, token: two.token })).json, { ok: true });
  assert.deepEqual((await web('owner', 'links', {})).json.links, []);
  assert.equal((await poll(two.token)).status, 401);
});

// ---- The audit's P2s on the server's side ----

test('S1-05: a linking dated further ahead than a code lasts (the clock was put back) has run out', { skip: noPhp }, async () => {
  forgetTries();
  const c = await codeKeys(newCode());
  const { ask } = await webAsk(c, 'Sam at example.com');
  assert.equal((await web('owner', 'open', { v: 1, pairId: c.pairId, ask })).status, 200);
  const file = join(data, 'tomlin', 'pairings.json');
  const all = JSON.parse(readFileSync(file, 'utf8'));
  all[c.pairId].expires += 86_400;
  writeFileSync(file, JSON.stringify(all));
  assert.equal((await web('owner', 'pairing', { pairId: c.pairId })).status, 404);
});

test('S1-10: after "bye" for a link not yet confirmed, the browser is not handed that answer', { skip: noPhp }, async () => {
  forgetTries();
  const code = newCode();
  const c = await codeKeys(code);
  const { ask } = await webAsk(c, 'Sam at example.com');
  assert.equal((await web('owner', 'open', { v: 1, pairId: c.pairId, ask })).status, 200);
  const s = specCodeKeys(code);
  const got = await home('pair-ask', { v: 1, pairId: s.pairId });
  const made = specAnswer(s, got.json.ask, { id: 'home-id-0002', name: 'Workshop PC' })!;
  assert.equal((await home('pair-answer', { v: 1, pairId: s.pairId, answer: made.answer })).status, 200);
  assert.equal((await home('bye', { v: 1, token: made.keys.token })).status, 200);
  assert.equal((await web('owner', 'pairing', { pairId: c.pairId })).status, 404);
  assert.equal((await web('owner', 'confirm', { pairId: c.pairId, ok: true })).status, 404);
});

test('S1-11: a request dated far ahead (the clock was put back) is dropped, not kept for ever', { skip: noPhp }, async () => {
  const { keys } = await linked();
  const tokenHash = keys.tokenHash;
  const q = await sealRequest(keys, 'status', {});
  assert.equal((await web('owner', 'ask', { tokenHash, id: q.id, box: q.box })).status, 200);
  const file = join(data, 'tomlin', `box-${tokenHash}.json`);
  const kept = JSON.parse(readFileSync(file, 'utf8'));
  kept.requests[q.id].at += 86_400;
  writeFileSync(file, JSON.stringify(kept));
  assert.equal((await web('owner', 'answers', { tokenHash, id: q.id, after: -1 })).json.gone, true);
  assert.equal((await web('owner', 'remove', { tokenHash })).status, 200);
});

test('S2-19: the home PC of a switched-off account is told so (403, not 401: the keys are kept), and let in again once it is on', { skip: noPhp }, async () => {
  const { token, keys } = await linked('sam');
  const file = join(data, 'accounts', 'users.json');
  const users = JSON.parse(readFileSync(file, 'utf8'));
  const id = Object.keys(users).find(k => users[k].name === 'sam')!;
  users[id].disabled = true;
  writeFileSync(file, JSON.stringify(users));
  try {
    const off = await home('poll', { v: 1, token, name: 'Workshop PC', version: '2.1.18', wait: 0 });
    assert.equal(off.status, 403);
    assert.match(off.json.error, /switched off/);
  } finally {
    const again = JSON.parse(readFileSync(file, 'utf8'));
    again[id].disabled = false;
    writeFileSync(file, JSON.stringify(again));
  }
  assert.equal((await home('poll', { v: 1, token, name: 'Workshop PC', version: '2.1.18', wait: 0 })).status, 200);
  assert.equal((await web('sam', 'remove', { tokenHash: keys.tokenHash })).status, 200);
});

test('S2-22: a request refused because twenty are waiting does not use up the hour\'s count', { skip: noPhp }, async () => {
  const { keys } = await linked();
  const tokenHash = keys.tokenHash;
  const box = (len: number, start: string) => start + 'A'.repeat(len - start.length);
  const idOf = (i: number) => `full${String(i).padStart(4, '0')}`.repeat(2);
  for (let i = 0; i < 20; i++) assert.equal((await web('owner', 'ask', { tokenHash, id: idOf(i), box: box(60, idOf(i)) })).status, 200);
  for (let i = 20; i < 25; i++) assert.equal((await web('owner', 'ask', { tokenHash, id: idOf(i), box: box(60, idOf(i)) })).status, 429);
  const rates = JSON.parse(readFileSync(join(data, 'accounts', 'rates.json'), 'utf8'));
  const counted = Object.entries<number[]>(rates).filter(([k]) => k.startsWith('tomlin:')).reduce((n, [, v]) => n + v.length, 0);
  assert.equal(counted, 20);
  assert.equal((await web('owner', 'remove', { tokenHash })).status, 200);
});

test('T-server-api-8: holding a home PC\'s call is a line of config.php, off unless set (each held call keeps a PHP process busy)', () => {
  const example = readFileSync(join(import.meta.dirname, '..', 'server', 'config.example.php'), 'utf8');
  assert.match(example, /'tomlin_hold' => 0,/);
  const door = readFileSync(join(import.meta.dirname, '..', 'server', 'api', 'tomlin.php'), 'utf8');
  assert.match(door, /tomlin_hold\(\$body\['wait'\] \?\? 0, \$config\['tomlin_hold'\] \?\? 0\)/);
  const lib = readFileSync(join(import.meta.dirname, '..', 'server', 'lib', 'tomlin.php'), 'utf8');
  assert.match(lib, /return min\(\$asked, is_int\(\$configured\) \? max\(0, min\(20, \$configured\)\) : 0\);/);
});
