// "Tomlin - connect to local LLM network", the link audit's last P1s on the window's side (src/apps/tomlin/link.ts):
// B3 an answer with no end, B6 a device clock that is off, B7 a long chat that will not fit, B8 the server's part cap,
// B10 a host's flood guard at "answers", B13 a link the server lists whose keys this desktop cannot see.
// The home PC is a stand-in that seals its answer parts itself; no PHP is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ANSWER_TEXT_MOST, HomeLink, HomeSaid, answerWait, fitTurns, type Door, type KeyStore, type LinkOptions } from '../src/apps/tomlin/link.ts';
import { REQUEST_BOX_MOST } from '../src/apps/tomlin/crypto.ts';
import { specOpen, specSeal, u } from './tomlin-home.ts';

type Part = { n: number; event: string; data: Record<string, unknown>; done: boolean };
type Fault = { status: number } | null;

/**
 * A desktop already linked to a stand-in home PC: `answer` says what the home PC sends back for each request (its
 * door, its body). `fault` can refuse any call to the server before it is looked at. `sent` keeps every request opened.
 */
function linkedTo(answer: (door: string, body: Record<string, unknown>) => Part[], options: LinkOptions = {}, fault: (op: string) => Fault = () => null, swap: (op: string) => Record<string, unknown> | undefined = () => undefined) {
  const toHome = randomBytes(32);
  const toWeb = randomBytes(32);
  const tokenHash = randomBytes(32).toString('hex');
  const store: KeyStore & { text: string | null } = {
    text: JSON.stringify({ v: 1, tokenHash, toHome: u(toHome), toWeb: u(toWeb), homeId: 'home-1', homeName: 'Stand-in PC', made: '' }),
    read: async () => store.text,
    write: async t => void (store.text = t),
    remove: async () => void (store.text = null),
  };
  const boxes = new Map<string, { box: string; done: boolean; n: number }[]>();
  const sent: { door: string; body: Record<string, unknown> }[] = [];
  const calls: { op: string; at: number }[] = [];
  const door: Door = async (op, body) => {
    calls.push({ op, at: Date.now() });
    const f = fault(op);
    if (f) throw Object.assign(new Error(String(f.status)), { status: f.status, data: {} });
    const swapped = swap(op);
    if (swapped) return swapped;
    if (op === 'links') return { links: [{ tokenHash, name: 'Stand-in PC', made: '', lastSeen: null, version: '2.2.2' }] };
    if (op === 'remove') return { ok: true };
    if (op === 'ask') {
      const inner = JSON.parse(specOpen(toHome, String(body.box), 'request') ?? 'null') as { door: string; body: Record<string, unknown> };
      sent.push(inner);
      const id = String(body.id);
      boxes.set(id, answer(inner.door, inner.body).map(p => ({ n: p.n, done: p.done, box: specSeal(toWeb, JSON.stringify({ event: p.event, data: p.data }), `answer|${id}|${p.n}`) })));
      return { ok: true };
    }
    if (op === 'answers') {
      const after = Number(body.after);
      return { parts: (boxes.get(String(body.id)) ?? []).filter(p => p.n > after).slice(0, 200), taken: true, gone: false };
    }
    throw Object.assign(new Error('no such op'), { status: 400, data: {} });
  };
  const link = new HomeLink(door, store, { pairEveryMs: 20, answerEveryMs: 5, collectMs: 2000, quietMs: 3000, chatQuietMs: 3000, ...options });
  return { link, store, sent, calls, tokenHash };
}

/** The usual home PC: opens with nothing typed, then answers a chat with `parts`. */
const opened = (chat: (body: Record<string, unknown>) => Part[]) => (door: string, body: Record<string, unknown>): Part[] => {
  if (door === 'unlock') return [{ n: 0, event: 'result', data: { session: 's1' }, done: true }];
  if (door === 'stop') return [{ n: 0, event: 'result', data: { stopped: true }, done: true }];
  if (door === 'chat') return chat(body);
  return [{ n: 0, event: 'result', data: {}, done: true }];
};

test('B3: an answer that does not end is cut off at its most, said so, and the home PC is asked to stop', async () => {
  const piece = 'x'.repeat(60_000);
  const { link, sent } = linkedTo(opened(() => Array.from({ length: 40 }, (_, n) => ({ n, event: 'text', data: { text: piece }, done: false }))));
  await link.load();
  await link.unlock();
  let shown = 0;
  const end = await link.chat([{ role: 'user', content: 'go on' }], null, t => void (shown += t.length));
  assert.equal(end.cut, true, 'the answer was cut off');
  assert.equal(shown, ANSWER_TEXT_MOST, 'no more than the most is handed on');
  for (let i = 0; i < 50 && !sent.some(s => s.door === 'stop'); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(sent.some(s => s.door === 'stop'), 'the home PC was asked to stop');
});

test('B6: a device clock ten minutes or more out does not end the linking at once; codes that ran out name the clock', async () => {
  // The server's own time for the code's end, 15 minutes behind this device's: the wait counts on this device's clock.
  const skewed = (pairing: () => Record<string, unknown>): Door => async op => {
    if (op === 'links') return { links: [] };
    if (op === 'open') return { ok: true, expires: new Date(Date.now() - 5 * 60_000).toISOString() };
    if (op === 'pairing') return pairing();
    return { ok: true };
  };
  let looks = 0;
  const store = { read: async () => null, write: async () => undefined, remove: async () => undefined };
  const waiting = new HomeLink(skewed(() => (looks++ < 3 ? { answer: null } : Promise.reject(Object.assign(new Error('404'), { status: 404, data: { error: 'No such code is waiting: it has run out, or was used.' } })) as never)), store, { pairEveryMs: 5 });
  await waiting.newWebCode();
  await waiting.startPairing('Sam', 'ABCD-EFGH-JKMN-PQRS');
  await assert.rejects(waiting.awaitPairing(), (e: unknown) => e instanceof HomeSaid && /clock/i.test(e.message) && looks > 3);
});

test('B7: a long chat is trimmed by its sealed size, so wide letters fit too; one message too long comes back as "toolong"', async () => {
  const wide = '漢'.repeat(60_000); // 180,000 bytes: three of these are far past the box
  const { link, sent } = linkedTo(opened(() => [{ n: 0, event: 'end', data: {}, done: true }]));
  await link.load();
  await link.unlock();
  await link.chat([{ role: 'user', content: wide }, { role: 'assistant', content: wide }, { role: 'user', content: wide }], null, () => undefined);
  const chat = sent.find(s => s.door === 'chat')!;
  assert.equal((chat.body.messages as unknown[]).length, 1, 'the older turns were left out');
  // Plain text: the same.
  assert.equal(fitTurns([{ role: 'user', content: 'a'.repeat(150_000) }, { role: 'user', content: 'b'.repeat(150_000) }]).length, 1);
  // One message that cannot fit on its own: refused before sending, with its own code, so the window can give it back.
  await assert.rejects(link.chat([{ role: 'user', content: '漢'.repeat(70_000) }], null, () => undefined), (e: unknown) => e instanceof HomeSaid && e.code === 'toolong');
  assert.ok(REQUEST_BOX_MOST > 0);
});

test('B8: past the server\'s 5,000 parts, the part that ends the answer is still taken and ends the chat', async () => {
  const parts: Part[] = Array.from({ length: 5000 }, (_, n) => ({ n, event: 'text', data: { text: 'a' }, done: false }));
  // TOMLIN counts the part the server refused (5000), so the ending part comes as 5001.
  parts.push({ n: 5001, event: 'end', data: { stopped: true }, done: true });
  const { link } = linkedTo(opened(() => parts));
  await link.load();
  await link.unlock();
  let shown = 0;
  const end = await link.chat([{ role: 'user', content: 'go' }], null, t => void (shown += t.length));
  assert.equal(shown, 5000);
  assert.equal(end.cut, true, 'said to be cut short');
});

test('B10: a host\'s flood guard (429, 403) at "answers" is waited out, slower each time, not the end of the chat', async () => {
  let refused = 0;
  const { link, calls } = linkedTo(
    opened(() => [{ n: 0, event: 'text', data: { text: 'hello' }, done: false }, { n: 1, event: 'end', data: {}, done: true }]),
    {},
    op => (op === 'answers' && refused < 7 && ++refused ? { status: refused % 2 ? 429 : 403 } : null),
  );
  await link.load();
  await link.unlock();
  let text = '';
  await link.chat([{ role: 'user', content: 'hi' }], null, t => void (text += t));
  assert.equal(text, 'hello');
  const asks = calls.filter(c => c.op === 'answers').map(c => c.at);
  const gaps = asks.slice(1).map((t, i) => t - asks[i]);
  assert.ok(gaps[5] > gaps[0] * 4, `the waits grow: ${gaps.join(', ')}`);
});

test('B13: Connect does not remove a link the server still lists without asking first', async () => {
  const listed = randomBytes(32).toString('hex');
  const removed: string[] = [];
  const door: Door = async (op, body) => {
    if (op === 'links') return { links: [{ tokenHash: listed, name: 'Workshop PC', made: '', lastSeen: new Date().toISOString(), version: '2.2.2' }] };
    if (op === 'remove') removed.push(String(body.tokenHash));
    return { ok: true };
  };
  const link = new HomeLink(door, { read: async () => null, write: async () => undefined, remove: async () => undefined });
  await link.load();
  await assert.rejects(link.newWebCode(), (e: unknown) => e instanceof HomeSaid && e.code === 'listed' && /Workshop PC/.test(e.message));
  assert.deepEqual(removed, [], 'nothing removed without asking');
  await link.newWebCode({ replace: true });
  assert.deepEqual(removed, [listed], 'removed once the person said so');
});

// ---- The audit's P2s on the window's side ----

test('S3-27: Remove answered by something that is not the door\'s "ok" (a web host\'s page) keeps the keys and says so', async () => {
  const { link, store } = linkedTo(opened(() => []), {}, () => null, op => (op === 'remove' ? { page: 'host' } : undefined));
  await link.load();
  const before = store.text;
  await assert.rejects(link.remove(), (e: unknown) => e instanceof HomeSaid && /server/.test(e.message));
  assert.equal(store.text, before, 'the keys are still here');
  assert.equal(link.linked, true);
});

test('S3-32: a keys file with a byte-order mark in front still works', async () => {
  const { link, store } = linkedTo(opened(() => []));
  store.text = `\ufeff${store.text}`;
  const loaded = await link.load();
  assert.ok(loaded.home, `said instead: ${loaded.note}`);
});

test('S3-55: "answers" answered by something that is not the door\'s (a web host\'s page) blames the server, not the home PC', async () => {
  const { link } = linkedTo(opened(() => [{ n: 0, event: 'result', data: { name: 'Stand-in PC', locked: false, models: [] }, done: true }]), {}, () => null,
    op => (op === 'answers' ? { page: 'host' } : undefined));
  await link.load();
  await assert.rejects(link.request('hello', {}), (e: unknown) => e instanceof HomeSaid && e.code !== 'silent' && /server/.test(e.message) && !/home PC did not answer/.test(e.message));
});

test('S3-57: a 404 at "pairing" that is not the door\'s own (a host\'s page) does not end the linking as "the codes ran out"', async () => {
  let looks = 0;
  const stop = new AbortController();
  const door: Door = async op => {
    if (op === 'links') return { links: [] };
    if (op === 'open') return { ok: true, expires: new Date(Date.now() + 600_000).toISOString() };
    if (op === 'pairing') {
      if (++looks >= 4) stop.abort();
      throw Object.assign(new Error('The server answered with an error (404).'), { status: 404, data: {} });
    }
    return { ok: true };
  };
  const link = new HomeLink(door, { read: async () => null, write: async () => undefined, remove: async () => undefined }, { pairEveryMs: 5 });
  await link.newWebCode();
  await link.startPairing('Sam', 'ABCD-EFGH-JKMN-PQRS');
  await assert.rejects(link.awaitPairing(stop.signal), (e: unknown) => (e as Error).name === 'AbortError');
  assert.ok(looks >= 4, 'it kept looking');
});

test('S3-58: Cancel pressed while the linking is being opened leaves no linking on the server', async () => {
  const confirms: unknown[] = [];
  let link: HomeLink;
  const door: Door = async (op, body) => {
    if (op === 'links') return { links: [] };
    if (op === 'open') {
      await link.cancelPairing();
      return { ok: true, expires: new Date(Date.now() + 600_000).toISOString() };
    }
    if (op === 'confirm') confirms.push(body);
    return { ok: true };
  };
  link = new HomeLink(door, { read: async () => null, write: async () => undefined, remove: async () => undefined });
  await link.newWebCode();
  await assert.rejects(link.startPairing('Sam', 'ABCD-EFGH-JKMN-PQRS'), (e: unknown) => (e as Error).name === 'AbortError');
  assert.equal(confirms.length, 1, 'the opened linking was refused on the server');
  assert.equal((confirms[0] as { ok: unknown }).ok, false);
});

test('spec item 12: Lock with a chat running asks the home PC to stop that chat, then locks', async () => {
  const { link, sent } = linkedTo(opened(() => []));
  await link.load();
  await link.unlock();
  link.lock('abcdefghijklmnop');
  for (let i = 0; i < 50 && sent.length < 3; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(sent.map(s => s.door), ['unlock', 'stop', 'lock']);
  assert.equal(sent[1].body.id, 'abcdefghijklmnop');
});

test('UI: an answer the keys cannot open no longer tells the person to remove a good link', async () => {
  const { link } = linkedTo(opened(() => []), {}, () => null, op => (op === 'answers' ? { parts: [{ n: 0, box: 'A'.repeat(60), done: true }], taken: true, gone: false } : undefined));
  await link.load();
  await assert.rejects(link.request('hello', {}), (e: unknown) => e instanceof HomeSaid && !/remove the link/i.test(e.message));
});

test('waiting for an answer asks four times a second only while parts are arriving, and backs off after a quiet second', () => {
  assert.equal(answerWait(250, 0, 0), 250, 'parts arriving');
  assert.equal(answerWait(250, 1500, 0), 500, 'a quiet second and more');
  assert.equal(answerWait(250, 3500, 0), 1000, 'quiet for over three seconds: about once a second');
  assert.equal(answerWait(250, 0, 3), 2000, 'after refusals, slower each time');
  assert.equal(answerWait(250, 0, 9), 250 * 64, 'up to a limit');
  // Asks in the first five seconds of a wait with nothing arriving: 11, where four a second for five seconds was 20.
  let t = 0;
  let asks = 0;
  while (t < 5000) {
    t += answerWait(250, t, 0);
    asks++;
  }
  assert.ok(asks <= 11, `${asks} asks in five quiet seconds`);
});
