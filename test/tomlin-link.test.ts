// "Tomlin - connect to local LLM network" at work (src/apps/tomlin/link.ts): linking with the two codes, what the home
// PC asks for each time the app is opened (a PIN, a password, or neither), status, chat and Stop, and both ways of
// ending a link. The browser's side is the app's own code; the server is the real PHP door on a throw-away data
// folder; the home PC is the stand-in (test/tomlin-home.ts) and, when TOMLIN's source is beside this project
// (../Tomlin/src, or TOMLIN_SRC), TOMLIN's own code as well.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HomeLink, HomeSaid, NO_ANSWER, NO_MODEL, fitTurns, type Door, type KeyStore, type LinkOptions } from '../src/apps/tomlin/link.ts';
import { TOMLIN_OLDEST, TOMLIN_RELEASE, agoWords, leftWords } from '../src/apps/tomlin.ts';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';
import { StandInHome, specCodeKeys, specJoin } from './tomlin-home.ts';

const noPhp = !hasPhp && 'no PHP';
// 3772: not used by any other test.
const PORT = 3772;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-tomlin-link-');
const PIN = '482915';
const PASSWORD = 'kettle-harbour-91';
let php: ChildProcess;
let cookie = '';

/** The page's way to the server: its header, its cookie, and a refusal thrown with its status (as ServiceApi does). */
const door: Door = async (op, body) => {
  const res = await fetch(`${BASE}/api/tomlin.php?op=${op}`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw Object.assign(new Error(String(json.error ?? res.status)), { status: res.status, data: json });
  return json;
};
/** Every op the page asked, in order (to see what is sent, and when). */
const asked: string[] = [];
const watched: Door = (op, body) => {
  asked.push(op);
  return door(op, body);
};

/** The person's file the keys are kept in. */
function files(): KeyStore & { text: string | null } {
  const f = {
    text: null as string | null,
    read: async () => f.text,
    write: async (t: string) => void (f.text = t),
    remove: async () => void (f.text = null),
  };
  return f;
}

const QUICK: LinkOptions = { pairEveryMs: 30, answerEveryMs: 20, collectMs: 700, quietMs: 2000, chatQuietMs: 2000 };
const forgetTries = () => { rmSync(join(data, 'accounts', 'rates.json'), { force: true }); rmSync(join(data, 'accounts', 'rates-address.json'), { force: true }); };
const said = (code: string, words?: RegExp) => (e: unknown) => e instanceof HomeSaid && e.code === code && (!words || words.test(e.message));
const homes: StandInHome[] = [];

/** A browser and a home PC, linked: each one's code is typed into the other, and the home PC chooses what is asked. */
async function linked(guard: 'pin' | 'password' | 'none' = 'pin', secret = PIN): Promise<{ link: HomeLink; store: ReturnType<typeof files>; home: StandInHome }> {
  forgetTries();
  const store = files();
  const link = new HomeLink(door, store, QUICK);
  assert.deepEqual(await link.load(), { home: null, note: '' });
  const home = new StandInHome(BASE);
  homes.push(home);
  const { shown } = await link.newWebCode({ replace: true });
  await link.startPairing('Sam at example.com', home.shownCode);
  const waiting = link.awaitPairing();
  assert.equal(await home.link(shown, guard, secret), '');
  await waiting;
  home.start();
  return { link, store, home };
}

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
  const res = await fetch(`${BASE}/api/auth.php?op=setup`, { method: 'POST', headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'owner', password: 'tomlin-link-passphrase-1' }) });
  assert.equal(res.status, 200);
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
});

after(() => {
  for (const h of homes) h.stop();
  php?.kill();
});

test('linking needs both codes: nothing is sent until the home PC\'s code is typed, and only the two keys are kept', { skip: noPhp }, async () => {
  forgetTries();
  asked.length = 0;
  const store = files();
  const link = new HomeLink(watched, store, QUICK);
  await link.load();
  assert.equal(link.linked, false);
  const home = new StandInHome(BASE);
  homes.push(home);

  // This desktop's code: made and shown, with nothing about it sent to the server.
  const web = await link.newWebCode();
  assert.match(web.shown, /^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/);
  assert.ok(web.expires - Date.now() > 590_000 && web.expires - Date.now() < 610_000, 'ten minutes');
  assert.equal(link.hasCode, true);
  assert.deepEqual(asked, ['links', 'links'], 'only the lists of links (on opening, and again at Connect): no "open" yet: the pair cannot be worked out from one code');
  // The home PC typing this desktop's code first finds nothing, and keeps its own code.
  const homeShown = home.shownCode;
  assert.equal(await home.link(web.shown, 'pin', PIN), 'pair-ask 404');
  assert.equal(home.shownCode, homeShown);

  // A home code that is not one is said so, and this desktop's code is still good.
  await assert.rejects(link.startPairing('Sam at example.com', 'ABCD-EFGH'), /16 letters and digits/);
  assert.equal(link.hasCode, true);
  assert.deepEqual(asked, ['links', 'links']);
  // A home code mistyped opens a pair the home PC does not hold: still nothing found there.
  await link.startPairing('Sam at example.com', '2222-3333-4444-5555');
  const wrong = link.awaitPairing();
  wrong.catch(() => undefined);
  assert.equal(await home.link(web.shown, 'pin', PIN), 'pair-ask 404');
  // Typed right (lower case, spaces): the pair replaces the mistyped one, and the home PC links.
  await link.startPairing('Sam at example.com', homeShown.toLowerCase().replaceAll('-', ' '));
  await assert.rejects(wrong, { name: 'AbortError' }, 'the wait on the mistyped code stopped');
  const waiting = link.awaitPairing();
  forgetTries();
  assert.equal(await home.link(web.shown.toLowerCase(), 'pin', PIN), '');
  assert.deepEqual(await waiting, { name: 'Workshop PC', id: 'standin-home-01' });
  assert.equal(link.linked, true);
  assert.equal(link.open, false, 'linking does not open the home PC');
  assert.equal(link.hasCode, false, 'the code is spent');
  assert.notEqual(home.shownCode, homeShown, 'and so is the home PC\'s');
  // The pairId sent was the one both codes make, web code first.
  assert.equal(specCodeKeys(specJoin(web.shown, homeShown)).pairId.length, 22);

  const kept = JSON.parse(store.text!);
  assert.deepEqual(Object.keys(kept).sort(), ['homeId', 'homeName', 'made', 'toHome', 'toWeb', 'tokenHash', 'v']);
  assert.equal(kept.toHome, home.keys!.toHome.toString('base64url'));
  assert.equal(kept.toWeb, home.keys!.toWeb.toString('base64url'));
  assert.equal(kept.tokenHash, home.keys!.tokenHash);
  const codes = [web.shown.replaceAll('-', ''), homeShown.replaceAll('-', '')];
  for (const secret of [...codes, home.keys!.token, PIN]) assert.ok(!store.text!.includes(secret), 'never a code, the home PC\'s pass or the PIN');
  // The server was never sent a key or a code either.
  const server = ['links.json', 'pairings.json'].map(f => readFileSync(join(data, 'tomlin', f), 'utf8')).join('\n');
  for (const secret of [kept.toHome, kept.toWeb, ...codes, home.keys!.token, PIN]) assert.ok(!server.includes(secret));

  // The codes cannot be used again, and a second Connect is refused while linked.
  const late = new StandInHome(BASE);
  late.homeCode = codes[1];
  assert.equal(await late.link(web.shown, 'pin', PIN), 'pair-ask 404');
  await assert.rejects(link.newWebCode(), /linked to a home PC already/);
  home.start();
  const loaded = await new HomeLink(door, store, QUICK).load();
  assert.equal(loaded.home?.name, 'Workshop PC');
  assert.equal(loaded.home?.id, 'standin-home-01');
  await link.remove();
});

test('a home PC that does not know both codes is refused, and nothing is linked', { skip: noPhp }, async () => {
  forgetTries();
  const store = files();
  const link = new HomeLink(door, store, QUICK);
  const { shown } = await link.newWebCode();
  const homeCode = 'TUVW-XYZ2-3456-7892';
  await link.startPairing('Sam at example.com', homeCode);
  const waiting = link.awaitPairing();
  waiting.catch(() => undefined);
  // Something in the middle knows the pairId (it saw it on the wire) but not the codes: its answer cannot carry the mac.
  const pairId = specCodeKeys(specJoin(shown, homeCode)).pairId;
  const fake = { v: 1, pub: 'BN' + 'A'.repeat(85), id: 'someone-else', name: 'Not your PC', tokenHash: 'cd'.repeat(32), mac: 'A'.repeat(43) };
  const res = await fetch(`${BASE}/api/tomlin.php?op=pair-answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 1, pairId, answer: fake }) });
  assert.equal(res.status, 200);
  await assert.rejects(waiting, said('', /The link was refused/));
  assert.equal(link.linked, false);
  assert.equal(link.hasCode, false, 'the code had its one answer');
  assert.equal(store.text, null, 'no keys were kept');
  assert.deepEqual((await door('links', {})).links, [], 'and the server holds no link');
  assert.ok(!readFileSync(join(data, 'tomlin', 'links.json'), 'utf8').includes('cd'.repeat(32)));
});

test('a new code, Cancel, or the window closing: the old codes are dead at once', { skip: noPhp }, async () => {
  forgetTries();
  const link = new HomeLink(door, files(), QUICK);
  const home = new StandInHome(BASE);
  const first = await link.newWebCode();
  await link.startPairing('Sam at example.com', home.shownCode);
  const stop = new AbortController();
  const waiting = link.awaitPairing(stop.signal);
  waiting.catch(() => undefined);
  // "New code": the linking opened with the old one is replaced.
  const second = await link.newWebCode();
  assert.notEqual(second.shown, first.shown);
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(await home.link(first.shown, 'pin', PIN), 'pair-ask 404', 'the old code finds nothing');
  await assert.rejects(link.awaitPairing(), /no code waiting/);
  // The window closes with a linking open.
  await link.startPairing('Sam at example.com', home.shownCode);
  await link.cancelPairing();
  assert.equal(link.hasCode, false);
  assert.equal(await home.link(second.shown, 'pin', PIN), 'pair-ask 404');
  await assert.rejects(link.startPairing('Sam at example.com', home.shownCode), /code has run out/);
  // Ten minutes on, this desktop's code is no use here either.
  let now = Date.now();
  const slow = new HomeLink(door, files(), { ...QUICK, now: () => now });
  await slow.newWebCode();
  now += 601_000;
  assert.equal(slow.hasCode, false);
  await assert.rejects(slow.startPairing('Sam at example.com', home.shownCode), /code has run out/);
});

test('a PIN: "hello" says it is asked, tries are counted at the home PC, five wrong pauses remote use', { skip: noPhp }, async () => {
  const { link, home } = await linked('pin', PIN);
  assert.deepEqual(await link.hello(), { name: 'Workshop PC', version: '9.9.9', guard: 'pin' });
  await assert.rejects(link.status(), said('pin'), 'nothing but hello and unlock works before the app is opened');
  await assert.rejects(link.unlock('111222'), said('pin', /That PIN is not right\. 4 tries left/));
  assert.equal(link.open, false);
  await link.unlock(PIN);
  assert.equal(link.open, true);
  assert.deepEqual(await link.status(), { name: 'Workshop PC', version: '9.9.9', locked: false, models: [{ id: 'qwen-test', kind: 'chat' }] });
  // A right PIN set the count back: four more wrong ones are counted from the start, the fifth pauses.
  for (const left of [4, 3, 2, 1]) await assert.rejects(link.unlock('333444'), said('pin', new RegExp(`${left} tr(y|ies) left`)));
  await assert.rejects(link.unlock('333444'), said('paused', /allowed again at the home PC/));
  await assert.rejects(link.unlock(PIN), said('paused'), 'even the right PIN, until the home PC allows it again');
  assert.equal(link.open, false);
  assert.equal((await link.hello()).guard, 'pin', 'hello still answers while paused');
  // Allowed again at the home PC.
  home.paused = false;
  home.pinFails = 0;
  await link.unlock(PIN);
  assert.equal((await link.status()).name, 'Workshop PC');
  await link.remove();
});

test('a password, or neither: the same door, and with neither "unlock" carries nothing', { skip: noPhp }, async () => {
  const one = await linked('password', PASSWORD);
  assert.equal((await one.link.hello()).guard, 'password');
  await assert.rejects(one.link.unlock('not-the-password'), said('pin', /That password is not right\. 4 tries left/));
  await assert.rejects(one.link.unlock(), said('pin'), 'nothing typed is a wrong try too');
  await one.link.unlock(PASSWORD);
  assert.equal((await one.link.status()).models.length, 1);
  // The owner changes the choice at the home PC: every opened app is shut, and hello says the new one.
  one.home.guard = 'pin';
  one.home.pin = PIN;
  one.home.sessions.clear();
  await assert.rejects(one.link.status(), said('pin'));
  assert.equal(one.link.open, false, 'the app starts again from hello');
  assert.equal((await one.link.hello()).guard, 'pin');
  await one.link.unlock(PIN);
  await one.link.remove();

  const two = await linked('none');
  assert.equal((await two.link.hello()).guard, 'none');
  await two.link.unlock();
  assert.equal(two.link.open, true);
  assert.equal((await two.link.status()).name, 'Workshop PC');
  // Still a session: closing shuts it, and every other door needs it.
  two.home.sessions.clear();
  await assert.rejects(two.link.status(), said('pin'));
  await two.link.unlock();
  await two.link.remove();
});

test('the opened session lives in memory only: closing locks it, and the home PC ending it means opening again', { skip: noPhp }, async () => {
  const { link, store, home } = await linked();
  await link.unlock(PIN);
  assert.equal(home.sessions.size, 1);
  const session = [...home.sessions][0];
  assert.ok(!store.text!.includes(session) && !store.text!.includes(PIN), 'neither the session nor the PIN is ever kept');
  // The window closes: "lock" is sent, and this end forgets the session at once.
  link.lock();
  assert.equal(link.open, false);
  for (let i = 0; i < 100 && home.sessions.size; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(home.sessions.size, 0, 'the home PC shut the session');
  await assert.rejects(link.status(), said('pin'));

  // Another device with the same files: the same link, asked for the PIN itself.
  const phone = new HomeLink(door, store, QUICK);
  assert.equal((await phone.load()).home?.name, 'Workshop PC');
  assert.equal(phone.open, false);
  await phone.unlock(PIN);
  assert.equal((await phone.status()).models.length, 1);
  // Fifteen idle minutes, a restart: the home PC forgets the session, and the next request says so.
  home.sessions.clear();
  await assert.rejects(phone.status(), said('pin'));
  assert.equal(phone.open, false);
  await phone.unlock(PIN);
  await phone.remove();
});

test('chat: pieces arrive in order as they are sent; no model, a locked TOMLIN and Stop are said in plain words', { skip: noPhp }, async () => {
  const { link, home } = await linked();
  await link.unlock(PIN);
  const pieces: string[] = [];
  let id = '';
  const end = await link.chat([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hello?' }], 'qwen-test', t => pieces.push(t), { onId: v => (id = v) });
  assert.deepEqual(end, { stopped: false, cut: false });
  assert.deepEqual(pieces, ['Hello', ' there', ', from home.']);
  assert.equal(id.length, 16);
  assert.deepEqual({ ...home.chats[0], session: '' }, { session: '', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hello?' }], model: 'qwen-test' });

  // Stop: the home PC ends the answer and says it was stopped.
  home.reply = Array.from({ length: 200 }, (_, i) => `w${i} `);
  home.pieceMs = 30;
  const got: string[] = [];
  let chatId = '';
  const long = link.chat([{ role: 'user', content: 'Count.' }], null, t => got.push(t), { onId: v => (chatId = v) });
  while (got.length < 3) await new Promise(r => setTimeout(r, 20));
  assert.equal(await link.stopChat(chatId), true);
  assert.deepEqual(await long, { stopped: true, cut: false });
  assert.ok(got.length >= 3 && got.length < 200);
  assert.deepEqual(got, home.reply.slice(0, got.length), 'nothing lost or out of order before the stop');
  assert.equal(await link.stopChat(chatId), false, 'a chat that has ended has nothing to stop');
  assert.equal('model' in home.chats[1], false, 'no model named: the home PC uses the one loaded');

  // Nothing loads by itself.
  home.models = [];
  assert.deepEqual((await link.status()).models, []);
  await assert.rejects(link.chat([{ role: 'user', content: 'Hello?' }], null, () => undefined), (e: unknown) => e instanceof HomeSaid && e.message === NO_MODEL);
  home.locked = true;
  assert.equal((await link.status()).locked, true);
  await assert.rejects(link.chat([{ role: 'user', content: 'Hello?' }], null, () => undefined), said('', /TOMLIN is locked on the home PC/));
  // A door this home PC does not have.
  await assert.rejects(link.request('jobs', { session: [...home.sessions][0] }), said('', /cannot do that yet/));
  assert.equal(link.open, true, 'an error that is not about opening keeps the app open');
  await link.remove();
});

test('the home PC switched off: "did not answer", in plain words, not a wait for ever', { skip: noPhp }, async () => {
  const { link, store, home } = await linked();
  await link.unlock(PIN);
  home.stop();
  await new Promise(r => setTimeout(r, 100));
  const from = Date.now();
  await assert.rejects(link.status(), (e: unknown) => e instanceof HomeSaid && e.code === 'silent' && e.message === NO_ANSWER);
  await assert.rejects(link.hello(), said('silent'));
  assert.ok(Date.now() - from < 6000);
  // A clock more than 15 minutes out is refused by the home PC, with its own words.
  home.start();
  const late = new HomeLink(door, store, { ...QUICK, now: () => Date.now() + 16 * 60_000 });
  await late.load();
  await assert.rejects(late.unlock(PIN), said('', /clocks .* differ/));
  await link.remove();
});

test('ending a link: Remove here deletes the keys and the home PC is refused; removed at home, the keys go here too', { skip: noPhp }, async () => {
  const one = await linked();
  await one.link.unlock(PIN);
  await one.link.remove();
  assert.equal(one.store.text, null, 'the browser\'s keys are deleted');
  assert.equal(one.link.linked, false);
  for (let i = 0; i < 100 && one.home.keys; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(one.home.lastPoll, 401, 'the home PC\'s next poll is refused');
  assert.deepEqual(await one.link.load(), { home: null, note: '' });

  // Removed at the home PC ("bye"): "ask" then answers 401, so an open window finds out at its next request, deletes
  // its keys and says the home PC removed the link; a window opened later finds out from "links".
  const two = await linked();
  await two.link.unlock(PIN);
  two.home.stop();
  assert.equal((await two.home.call('bye', { v: 1, token: two.home.keys!.token })).status, 200);
  const text = two.store.text!;
  await assert.rejects(two.link.status(), said('removed', /The home PC removed this link/));
  assert.equal(two.store.text, null);
  assert.equal(two.link.linked, false);
  assert.equal(two.link.open, false);
  const other = files();
  other.text = text;
  const later = new HomeLink(door, other, QUICK);
  const loaded = await later.load();
  assert.equal(loaded.home, null);
  assert.match(loaded.note, /The home PC removed this link/);
  assert.equal(other.text, null);
  // And the first thing an opening app asks, "hello", finds out the same way.
  const three = await linked();
  three.home.stop();
  assert.equal((await three.home.call('bye', { v: 1, token: three.home.keys!.token })).status, 200);
  await assert.rejects(three.link.hello(), said('removed'));
  assert.equal(three.store.text, null);
});

test('A2: an answer to "links" that is not a list (a host page, a filter page) keeps the keys and says it could not check', { skip: noPhp }, async () => {
  const { store, home } = await linked();
  const kept = store.text;
  // ServiceApi hands back {} for a 200 page that is not JSON; a damaged answer may carry anything else.
  for (const answer of [{}, { links: 'maintenance' }, { links: null }] as Record<string, unknown>[]) {
    const odd: Door = (op, body) => (op === 'links' ? Promise.resolve(answer) : door(op, body));
    const link = new HomeLink(odd, store, QUICK);
    await assert.rejects(link.load(), said('unchecked', /could not check/));
    assert.equal(store.text, kept, 'the keys are still there');
  }
  // The real list still finds the link.
  assert.equal((await new HomeLink(door, store, QUICK).load()).home?.name, home.name);
});

test('A3: a 401 that is not the door\'s own "no such link" (a host or proxy asking for a login) keeps the keys', { skip: noPhp }, async () => {
  const { link, store } = await linked('none', '');
  const kept = store.text;
  const host401 = () => Promise.reject(Object.assign(new Error('401'), { status: 401, data: {} }));
  // Every call to the door answered by something in front of it that wants a login.
  const proxied = new HomeLink((op, body) => (op === 'links' ? door(op, body) : host401()), store, QUICK);
  await proxied.load();
  await assert.rejects(proxied.hello(), (e: unknown) => !said('removed')(e));
  assert.equal(store.text, kept, 'the keys are still there');
  // The door's own 401 for a link it still lists (a mix-up somewhere in between): checked against the list, kept.
  const mixed = new HomeLink((op, body) => (op === 'ask' ? Promise.reject(Object.assign(new Error('No such link'), { status: 401, data: { error: 'No such link: it was removed, here or at the home PC.', link: 'gone' } })) : door(op, body)), store, QUICK);
  await mixed.load();
  await assert.rejects(mixed.hello(), (e: unknown) => !said('removed')(e));
  assert.equal(store.text, kept, 'still there');
  // Removed for real: the door's 401 and the list agree, so the keys go.
  await link.remove();
  store.text = kept;
  const real = new HomeLink(door, store, QUICK);
  (real as unknown as { kept: unknown }).kept = JSON.parse(kept!);
  await assert.rejects(real.hello(), said('removed'));
  assert.equal(store.text, null);
});

test('A4: a window open from before a Remove does not delete the new link\'s keys', { skip: noPhp }, async () => {
  const { link: first, store } = await linked('none', '');
  // A second window on the same files, opened while the first link was there.
  const stale = new HomeLink(door, store, QUICK);
  await stale.load();
  assert.equal(stale.linked, true);
  // Removed in the first window, and linked again to a new home PC in a third.
  await first.remove();
  const again = new HomeLink(door, store, QUICK);
  await again.load();
  const home = new StandInHome(BASE);
  homes.push(home);
  forgetTries();
  const { shown } = await again.newWebCode({ replace: true });
  await again.startPairing('Sam at example.com', home.shownCode);
  const waiting = again.awaitPairing();
  assert.equal(await home.link(shown, 'none', ''), '');
  await waiting;
  home.start();
  const fresh = store.text;
  assert.ok(fresh && JSON.parse(fresh).tokenHash === again.tokenHash);
  // The stale window finds its link gone: it says so, and leaves the new keys alone.
  await assert.rejects(stale.hello(), said('removed'));
  assert.equal(store.text, fresh, 'the new link\'s keys are still there');
  await stale.remove();
  assert.equal(store.text, fresh, 'Remove in the stale window does not touch them either');
  assert.equal((await new HomeLink(door, store, QUICK).load()).home?.name, home.name);
});

test('B2: a call to the server that is never answered ends in time as "could not be reached", not a window that hangs', async () => {
  const never: Door = () => new Promise(() => undefined);
  const store = files();
  const link = new HomeLink(never, store, { ...QUICK, callMs: 150 });
  const began = Date.now();
  await assert.rejects(link.load(), (e: unknown) => (e as { status?: unknown }).status === 0 && /could not be reached/.test((e as Error).message));
  assert.ok(Date.now() - began < 2000, 'ended at the time limit');
});

test('B1: one damaged mailbox file does not break the list of links; it is set aside and the link carries on', { skip: noPhp }, async () => {
  const { link } = await linked('none', '');
  const box = join(data, 'tomlin', `box-${link.tokenHash}.json`);
  writeFileSync(box, '{"web": 1, "requests": {');
  const listed = (await door('links', {})).links as { tokenHash: string }[];
  assert.ok(listed.some(l => l.tokenHash === link.tokenHash), 'the list still answers, with the link in it');
  assert.ok(readdirSync(join(data, 'tomlin')).some(f => f.startsWith(`box-${link.tokenHash}.damaged-`)), 'the damaged file is kept aside');
  // The mailbox starts empty, and a request goes through it.
  assert.equal((await link.hello()).name, 'Workshop PC');
});

test('B4: a stumble from the server while waiting for the home PC (500, 503, 429, 423) is looked past while the codes last', { skip: noPhp }, async () => {
  for (const status of [500, 503, 429, 423]) {
    forgetTries();
    let stumbles = 2;
    const shaky: Door = (op, body) => (op === 'pairing' && stumbles-- > 0 ? Promise.reject(Object.assign(new Error(String(status)), { status, data: {} })) : door(op, body));
    const store = files();
    const link = new HomeLink(shaky, store, QUICK);
    await link.load();
    const home = new StandInHome(BASE);
    homes.push(home);
    const { shown } = await link.newWebCode({ replace: true });
    await link.startPairing('Sam at example.com', home.shownCode);
    const waiting = link.awaitPairing();
    assert.equal(await home.link(shown, 'none', ''), '', `${status}`);
    assert.equal((await waiting).name, 'Workshop PC', `${status}: linked`);
    assert.ok(stumbles < 0, 'the stumbles happened');
    await link.remove();
  }
});

test('B5: the confirm reaches the server but its reply is lost: the link is taken off again, and Connect in the same window clears any left', { skip: noPhp }, async () => {
  forgetTries();
  for (const l of (await door('links', {})).links as { tokenHash: string }[]) await door('remove', { tokenHash: l.tokenHash });
  let lose = true;
  const lossy: Door = async (op, body) => {
    const r = await door(op, body);
    if (op === 'confirm' && body.ok === true && lose) throw Object.assign(new Error('lost'), { status: 0, data: {} });
    return r;
  };
  const store = files();
  const link = new HomeLink(lossy, store, QUICK);
  await link.load();
  const home = new StandInHome(BASE);
  homes.push(home);
  const { shown } = await link.newWebCode();
  await link.startPairing('Sam at example.com', home.shownCode);
  const waiting = link.awaitPairing();
  assert.equal(await home.link(shown, 'none', ''), '');
  await assert.rejects(waiting);
  assert.equal(store.text, null, 'no keys kept here');
  assert.deepEqual((await door('links', {})).links, [], 'and no live link left on the server');
  // Taking it off failed too (the server out of reach just then): Connect in this same window still clears it.
  lose = false;
  const half = new HomeLink(door, files(), QUICK);
  await half.load();
  forgetTries();
  const again = await linked('none', '');
  const leftOver = again.link.tokenHash;
  again.store.text = null;
  await half.newWebCode({ replace: true });
  assert.ok(!((await door('links', {})).links as { tokenHash: string }[]).some(l => l.tokenHash === leftOver), 'Connect looked again and cleared it');
});

test('keys lost here (the file deleted): the dead link gives way to a new one on Connect', { skip: noPhp }, async () => {
  const { store, home } = await linked();
  store.text = null;
  const link = new HomeLink(door, store, QUICK);
  assert.deepEqual(await link.load(), { home: null, note: '' });
  assert.equal(((await door('links', {})).links as unknown[]).length, 1, 'the server still lists it');
  // A file that is not a keys file is the same as none, and says so.
  store.text = '{"v":1,"tokenHash":"x"}';
  assert.match((await link.load()).note, /could not be read/);
  await link.newWebCode({ replace: true });
  assert.deepEqual((await door('links', {})).links, []);
  for (let i = 0; i < 100 && home.keys; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(home.lastPoll, 401);
  await link.cancelPairing();
});

test('small words: what is sent of a long chat, "last seen", and the time left on a code', () => {
  const long = Array.from({ length: 260 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `turn ${i}` }));
  const fit = fitTurns(long);
  assert.equal(fit.length, 200);
  assert.equal(fit.at(-1)!.content, 'turn 259');
  const heavy = fitTurns([{ role: 'user', content: 'a'.repeat(150_000) }, { role: 'assistant', content: 'b'.repeat(100_000) }, { role: 'user', content: 'now' }]);
  assert.deepEqual(heavy.map(t => t.content.length), [100_000, 3]);
  assert.equal(fitTurns([{ role: 'user', content: 'c'.repeat(300_000) }]).length, 1, 'the newest turn always goes (the home PC says if it is too long)');
  const now = Date.parse('2026-11-29T12:00:00Z');
  assert.equal(agoWords(null, now), 'has not been seen yet');
  assert.equal(agoWords('2026-11-29T11:59:30Z', now), 'was seen just now');
  assert.equal(agoWords('2026-11-29T11:40:00Z', now), 'was last seen 20 minutes ago');
  assert.equal(agoWords('2026-11-29T07:00:00Z', now), 'was last seen 5 hours ago');
  assert.equal(agoWords('2026-11-20T12:00:00Z', now), 'was last seen 9 days ago');
  assert.equal(leftWords(599_000), '9:59');
  assert.equal(leftWords(5_200), '0:06');
  assert.equal(leftWords(-4), '0:00');
  // Where the guide sends someone who has no TOMLIN yet: its public release page, over https, and nowhere else.
  assert.equal(TOMLIN_RELEASE, 'https://github.com/Matthew4509/Tomlin/releases/latest');
  assert.equal(TOMLIN_OLDEST, '2.2.2');
});

// ---- With TOMLIN's own code as the home PC, when it is beside this project ----
const refDir = process.env.TOMLIN_SRC ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'Tomlin', 'src');
const noRef = noPhp || (!existsSync(join(refDir, 'remoterun.ts')) && 'TOMLIN\'s source is not beside this project');

test('with TOMLIN\'s own code at the home end: two codes, each guard, status, chat with and without a model, and both Removes', { skip: noRef }, async () => {
  const { RemoteRunner } = await import(pathToFileURL(join(refDir, 'remoterun.ts')).href);
  let loaded = false;
  const enc = new TextEncoder();
  const local = async (path: string): Promise<Response> => {
    if (path === '/v1/models') return new Response(JSON.stringify({ object: 'list', data: loaded ? [{ id: 'qwen-test', object: 'model' }] : [] }), { status: 200 });
    if (!loaded) return new Response(JSON.stringify({ error: { message: 'not connected' } }), { status: 409 });
    const piece = (t: string) => enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
    return new Response(new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(piece('Hello'));
        c.enqueue(piece(' there'));
        c.enqueue(enc.encode('data: [DONE]\n\n'));
        c.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const faults: string[] = [];
  const disk: { state: unknown } = { state: {} };
  const runner = new RemoteRunner({
    read: async () => structuredClone(disk.state), write: async (s: unknown) => void (disk.state = structuredClone(s)),
    fetch: (url: string, init: RequestInit) => fetch(url, init), local, name: () => 'Study PC', version: '9.9.9', secondMs: 30,
    fault: (where: string, e: unknown) => void faults.push(`${where}: ${(e as Error).message}`),
  });
  const SLOW: LinkOptions = { ...QUICK, collectMs: 5000, quietMs: 8000, chatQuietMs: 8000 };
  /** Both apps in front of the person: each one's code typed into the other, and the choice made at the home PC. */
  const linkBoth = async (link: HomeLink, guard: string, secret: string | null) => {
    forgetTries();
    await link.load();
    const web = await link.newWebCode();
    const homeCode = (await runner.view()).homeCode.code as string;
    assert.match(homeCode, /^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/);
    // TOMLIN OS's code typed at home before the home code is typed here: TOMLIN says the two do not match yet, and keeps its code.
    await assert.rejects(runner.link(`${BASE}/`, web.shown, guard, secret), /no link waiting for these two codes/);
    assert.equal((await runner.view()).homeCode.code, homeCode);
    await link.startPairing('Sam at example.com', homeCode);
    const waiting = link.awaitPairing();
    const view = await runner.link(`${BASE}/`, web.shown, guard, secret);
    assert.equal(view.link.webName, 'Sam at example.com');
    assert.equal(view.guard, guard);
    assert.deepEqual(await waiting, { name: 'Study PC', id: (disk.state as { id: string }).id });
  };
  try {
    await runner.setOn(true);
    const store = files();
    const link = new HomeLink(door, store, SLOW);
    await linkBoth(link, 'pin', PIN);
    assert.equal(JSON.parse(store.text!).toHome, (disk.state as { link: { toHome: string } }).link.toHome, 'both ends hold the same keys');

    assert.deepEqual(await link.hello(), { name: 'Study PC', version: '9.9.9', guard: 'pin' });
    await assert.rejects(link.status(), said('pin'));
    await assert.rejects(link.unlock('111222'), said('pin', /That PIN is not right\. 4 tries left/));
    await link.unlock(PIN);
    assert.deepEqual(await link.status(), { name: 'Study PC', version: '9.9.9', locked: false, models: [] });
    await assert.rejects(link.chat([{ role: 'user', content: 'Hello?' }], null, () => undefined), (e: unknown) => e instanceof HomeSaid && e.message === NO_MODEL, 'TOMLIN\'s own words for no model are the ones this app expects');
    loaded = true;
    assert.deepEqual((await link.status()).models, [{ id: 'qwen-test', kind: 'chat' }]);
    let text = '';
    assert.deepEqual(await link.chat([{ role: 'user', content: 'Hello?' }], 'qwen-test', t => (text += t)), { stopped: false, cut: false });
    assert.equal(text, 'Hello there');
    assert.equal((await runner.view()).phase, 'connected');
    assert.equal(((await door('links', {})).links as { name: string; version: string }[])[0].version, '9.9.9');

    // The owner changes the choice at the home PC to a password, then to neither: every opened app is shut.
    await runner.setGuard('password', PASSWORD);
    await assert.rejects(link.status(), said('pin'));
    assert.equal((await link.hello()).guard, 'password');
    await assert.rejects(link.unlock(PIN), said('pin', /That password is not right/));
    await link.unlock(PASSWORD);
    assert.equal((await link.status()).name, 'Study PC');
    await runner.setGuard('none', null);
    await assert.rejects(link.status(), said('pin'));
    assert.equal((await link.hello()).guard, 'none');
    await link.unlock();
    assert.equal((await link.status()).name, 'Study PC');

    // Removed here: TOMLIN finds out at its next poll, deletes its keys and says so.
    await link.remove();
    for (let i = 0; i < 200 && (await runner.view()).link; i++) await new Promise(r => setTimeout(r, 25));
    const ended = await runner.view();
    assert.equal(ended.link, null);
    assert.equal(ended.note, 'TOMLIN OS removed this link.');

    // Linked again, and removed at the home PC this time: the browser finds out, deletes its keys and says so.
    const again = new HomeLink(door, store, SLOW);
    await linkBoth(again, 'none', null);
    await again.unlock();
    await runner.remove();
    assert.equal((await runner.view()).link, null);
    await assert.rejects(again.status(), said('removed', /The home PC removed this link/));
    assert.equal(store.text, null);
    assert.deepEqual((await door('links', {})).links, []);
    assert.deepEqual(faults, []);
  } finally {
    runner.stop();
  }
});
