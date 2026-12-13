// Hardening checks for ACC-P0-1 (a switched-off account answers like an unknown name), against the real PHP server on a
// throw-away data folder. Four names side by side: unknown, live + wrong password, switched off + wrong, switched off +
// right. Every door a stranger can reach must answer them alike (status, body, headers), in about the same time, with
// the same brakes; and nothing is mailed for a switched-off name.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

// 3775: not used by any other test.
const PORT = 3775;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-harden-acc-');
const mailLog = join(data, 'mail.log');
const noPhp = !hasPhp && 'no PHP';
let php: ChildProcess | null = null;

type Answer = { status: number; json: any; headers: Record<string, string>; ms: number };

class Client {
  cookie = '';
  async call(op: string, body?: unknown, solve = true): Promise<Answer> {
    const t0 = performance.now();
    const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const ms = performance.now() - t0;
    const set = res.headers.get('set-cookie');
    if (set) {
      const [pair] = set.split(';');
      this.cookie = /=deleted$|=$/.test(pair) || /Max-Age=0/i.test(set) ? '' : pair;
    }
    if (op === 'login' && res.status === 428 && solve) {
      const c = await this.call('captcha');
      return this.call(op, { ...(body as object), captchaId: c.json.id, captcha: c.json.answer }, false);
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { if (k !== 'date') headers[k] = v; });
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, headers, ms };
  }
}

const clearBrakes = () => rmSync(join(data, 'accounts', 'throttle.json'), { force: true });
const mails = () => (existsSync(mailLog) ? readFileSync(mailLog, 'utf8').trim().split('\n').filter(Boolean) : []);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const owner = new Client();
const OWNER_PASS = 'lantern-orchard-harbour-47';
const LIVE_PASS = 'livias-good-pass-71';
const OFF_PASS = 'bobs-good-pass-99';
const WRONG = 'a-wrong-guess-123';
const offKey = randomBytes(32).toString('hex');
const liveKey = randomBytes(32).toString('hex');
let bobId = '';

async function switchBob(off: boolean): Promise<void> {
  const r = await owner.call('user-disable', { id: bobId, disabled: off, password: OWNER_PASS });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_TEST_CAPTCHA: '1', DESKTOP_MAIL_LOG: mailLog },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${BASE}/storage.json`); break; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.equal((await owner.call('setup', { name: 'sampleowner', display: 'Sample Owner', password: OWNER_PASS })).status, 200);
  for (const [name, pass, key] of [['livia', LIVE_PASS, liveKey], ['bob', OFF_PASS, offKey]] as const) {
    const made = await owner.call('user-create', { name, display: name, next: pass, password: OWNER_PASS });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    if (name === 'bob') bobId = made.json.user.id;
    const p = new Client();
    assert.equal((await p.call('login', { name, password: pass })).status, 200);
    const rk = await p.call('recovery-key', { password: pass, rkAuth: key });
    assert.equal(rk.status, 200, JSON.stringify(rk.json));
    const em = await p.call('unlock-email', { password: pass, email: `${name}@example.test` });
    assert.equal(em.status, 200, JSON.stringify(em.json));
  }
  await switchBob(true);
});

after(() => {
  php?.kill();
});

// ---- H1.1 the answers, byte for byte ----------------------------------------------------------------------------

test('H1.1 login, login by a made-up unlock link, and recover-start: the four names get the same status, body and headers', { skip: noPhp }, async () => {
  const rows = {
    unknown: { name: 'nobody-here', password: WRONG, rk: offKey },
    liveWrong: { name: 'livia', password: WRONG, rk: randomBytes(32).toString('hex') },
    offWrong: { name: 'bob', password: WRONG, rk: randomBytes(32).toString('hex') },
    offRight: { name: 'bob', password: OFF_PASS, rk: offKey },
  };
  const unlock = randomBytes(32).toString('base64url');
  for (const [door, make] of [
    ['login', (r: typeof rows.unknown) => ({ name: r.name, password: r.password })],
    ['login', (r: typeof rows.unknown) => ({ name: r.name, password: r.password, unlock })],
    ['recover-start', (r: typeof rows.unknown) => ({ name: r.name, rkAuth: r.rk })],
  ] as const) {
    const got: Record<string, Answer> = {};
    for (const [label, r] of Object.entries(rows)) {
      clearBrakes();
      got[label] = await new Client().call(door, make(r));
    }
    const strip = (a: Answer) => ({ status: a.status, json: a.json, headers: a.headers });
    for (const label of Object.keys(rows)) {
      assert.deepEqual(strip(got[label]), strip(got.unknown), `${door}${'unlock' in make(rows.unknown) ? ' (unlock link)' : ''}: "${label}" answers unlike an unknown name`);
    }
    assert.equal(got.unknown.status, 401);
    assert.equal(got.unknown.headers['set-cookie'], undefined, 'a refusal sets no cookie');
  }
});

test('H1.1 a real unlock link, mailed while the account was live, used after it was switched off: refused like an unknown name, and the try is spent', { skip: noPhp }, async () => {
  await switchBob(false);
  clearBrakes();
  const c = new Client();
  // Five wrong tries hold the name from this address; then the unlock mail goes out.
  for (let i = 0; i < 5; i++) await c.call('login', { name: 'bob', password: WRONG });
  const before = mails().length;
  await c.call('unlock-mail', { name: 'bob' });
  const sent = mails().slice(before);
  assert.equal(sent.length, 1, 'the unlock link was mailed while bob was live and held');
  const token = /#unlock=([A-Za-z0-9_-]+)/.exec(JSON.parse(sent[0]).text)?.[1] ?? '';
  assert.ok(token);
  await switchBob(true);
  const linked = await c.call('login', { name: 'bob', password: OFF_PASS, unlock: token });
  clearBrakes();
  const unknown = await new Client().call('login', { name: 'nobody-here', password: WRONG });
  assert.deepEqual([linked.status, linked.json, linked.headers], [unknown.status, unknown.json, unknown.headers]);
  const info = await new Client().call('unlock-link', { token });
  assert.equal(info.json?.tries, 2, 'the switched-off try used one of the link\'s three tries');
  // Leave bob with no live link for the tests after this one.
  await switchBob(false);
  clearBrakes();
  assert.equal((await new Client().call('login', { name: 'bob', password: OFF_PASS })).status, 200);
  await switchBob(true);
});

// ---- H1.2 timing -------------------------------------------------------------------------------------------------

// Rounds of the four names: login's slow hash makes each try jitter by a few ms, and 100 rounds bring a 1 ms gap out of it.
const ROUNDS_TIMED = 100;
type Timed = { med: Record<string, number>; raw: Record<string, number[]> };
async function timings(door: 'login' | 'recover-start'): Promise<Timed> {
  const rows: Array<[string, string, string]> = [
    ['unknown', 'nobody-here', WRONG], ['liveWrong', 'livia', WRONG], ['offWrong', 'bob', WRONG], ['offRight', 'bob', OFF_PASS],
  ];
  const times: Record<string, number[]> = {};
  // Interleaved, so a slow patch of the machine falls on all four alike, and the order turned each round, so no name
  // is always first; one warm-up round is dropped.
  for (let round = 0; round <= ROUNDS_TIMED; round++) {
    for (const [label, name, password] of [...rows.slice(round % rows.length), ...rows.slice(0, round % rows.length)]) {
      clearBrakes();
      const body = door === 'login' ? { name, password } : { name, rkAuth: label === 'offRight' ? offKey : randomBytes(32).toString('hex') };
      const a = await new Client().call(door, body);
      assert.equal(a.status, 401, `${door} ${label}: ${JSON.stringify(a.json)}`);
      if (round > 0) (times[label] ??= []).push(a.ms);
    }
  }
  return { med: Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Math.round(median(v) * 10) / 10])), raw: times };
}
const measured: Partial<Record<'login' | 'recover-start', Timed>> = {};
// Allowed: 2 ms or 15% of the faster, whichever is more.
const alike = (a: number, b: number) => Math.abs(a - b) <= Math.max(2, Math.min(a, b) * 0.15);

test('H1.2 timing, the revision: a switched-off name (right password or wrong) takes as long as a live name with a wrong one', { skip: noPhp }, async t => {
  for (const door of ['login', 'recover-start'] as const) {
    const { med } = (measured[door] = await timings(door));
    t.diagnostic(`${door} medians (ms) of ${ROUNDS_TIMED}: ${JSON.stringify(med)}`);
    for (const label of ['offWrong', 'offRight']) {
      assert.ok(alike(med[label], med.liveWrong), `${door}: "${label}" ${med[label]} ms, a live name ${med.liveWrong} ms`);
    }
  }
});

// A name that exists writes a line to its sign-in history on every refusal; an unknown name does the same file work on
// a history file nobody sees, so the time cannot tell which names exist. Without it the gap was 2-3 ms in every round.
// Compared round by round (each round asks all four names back to back), so the machine's own ups and downs, which move
// two unknown names apart by over 1 ms, fall on both sides alike. The bar is 1.5 ms: the history write was 2-3 ms at
// "Forgot your password?" before an unknown name did the same work. About 1 ms is left, from a person's history file
// being longer than the one for unknown names; seeing it takes some 100 tries per name, and the brakes hold a name after
// 5 wrong tries from one address.
const BAR = { login: 1.5, 'recover-start': 1.5 } as const;
// Run on a quiet machine, with this file alone: under npm test many files run at once and their load moves the times
// by more than the bar.
const quiet = process.env.HARDEN_TIMING === '1' || 'timing: run with HARDEN_TIMING=1, this file alone, on a quiet machine';
test('H1.2 timing, any name: an unknown name takes as long as one that exists (no history write tells them apart)', { skip: noPhp || (quiet === true ? false : quiet) }, async t => {
  for (const door of ['login', 'recover-start'] as const) {
    const { raw } = measured[door] ?? (measured[door] = await timings(door));
    const gaps = Object.fromEntries(['liveWrong', 'offWrong', 'offRight'].map(label => [label, Math.round(median(raw[label].map((ms, i) => ms - raw.unknown[i])) * 100) / 100]));
    t.diagnostic(`${door} median gap to an unknown name, round by round (ms): ${JSON.stringify(gaps)}`);
    for (const [label, gap] of Object.entries(gaps)) {
      assert.ok(Math.abs(gap) <= BAR[door], `${door}: "${label}" is ${gap} ms slower than an unknown name, round by round (bar ${BAR[door]} ms)`);
    }
  }
});

// ---- H1.3 brakes -------------------------------------------------------------------------------------------------

test('H1.3 brakes: each of the four spends the same tries, and the hold (429) comes after the same count', { skip: noPhp }, async () => {
  const rows: Array<[string, string, string, string]> = [
    ['unknown', 'nobody-here', WRONG, offKey], ['liveWrong', 'livia', WRONG, randomBytes(32).toString('hex')],
    ['offWrong', 'bob', WRONG, randomBytes(32).toString('hex')], ['offRight', 'bob', OFF_PASS, offKey],
  ];
  for (const door of ['login', 'recover-start'] as const) {
    const counts: Record<string, number> = {};
    const holds: Record<string, unknown> = {};
    for (const [label, name, password, rk] of rows) {
      clearBrakes();
      const c = new Client();
      let n = 0;
      let last: Answer | null = null;
      for (; n < 30; n++) {
        last = await c.call(door, door === 'login' ? { name, password } : { name, rkAuth: rk });
        if (last.status === 429) break;
      }
      counts[label] = n;
      // The wait in the words and the header can tick over a second between two names: the numbers are left out.
      holds[label] = [last?.status, String(last?.json?.error ?? '').replace(/\d+/g, 'N'), Object.keys(last?.headers ?? {}).sort()];
    }
    assert.ok(counts.unknown < 30, `${door}: no hold came at all`);
    for (const label of Object.keys(counts)) {
      assert.equal(counts[label], counts.unknown, `${door}: "${label}" was held after ${counts[label]} tries, an unknown name after ${counts.unknown}`);
      assert.deepEqual(holds[label], holds.unknown, `${door}: "${label}"'s hold answers unlike an unknown name's`);
    }
  }
  clearBrakes();
});

// ---- H1.4 the unlock mail ----------------------------------------------------------------------------------------

test('H1.4 "Email me an unlock link" for a held, switched-off name: the same answer as any other, and no mail is sent', { skip: noPhp }, async () => {
  clearBrakes();
  const c = new Client();
  for (let i = 0; i < 5; i++) await c.call('login', { name: 'bob', password: WRONG });
  const held = await c.call('login', { name: 'bob', password: WRONG });
  assert.equal(held.status, 429, 'bob is held from this address');
  const before = mails().length;
  const off = await c.call('unlock-mail', { name: 'bob' });
  const unknown = await c.call('unlock-mail', { name: 'nobody-here' });
  assert.deepEqual([off.status, off.json, off.headers], [unknown.status, unknown.json, unknown.headers]);
  assert.equal(mails().length, before, 'a mail went out for a switched-off account');
  clearBrakes();
});

// ---- H1.5 switched back on ---------------------------------------------------------------------------------------

test('H1.5 switched back on: the right password signs in at once, and the history shows the refusals', { skip: noPhp }, async () => {
  clearBrakes();
  const c = new Client();
  assert.equal((await c.call('login', { name: 'bob', password: OFF_PASS })).status, 401);
  assert.equal((await c.call('recover-start', { name: 'bob', rkAuth: offKey })).status, 401);
  await switchBob(false);
  // No clearing of the brakes: the refusals just above must not hold the person out once the owner switches them on.
  const back = await c.call('login', { name: 'bob', password: OFF_PASS });
  assert.equal(back.status, 200, JSON.stringify(back.json));
  const events = ((await c.call('history')).json?.history ?? []).map((r: { event: string }) => r.event);
  assert.ok(events.includes('Sign-in refused (account switched off)'), JSON.stringify(events));
  assert.ok(events.includes('"Forgot your password?" refused (account switched off)'), JSON.stringify(events));
  await switchBob(true);
});
