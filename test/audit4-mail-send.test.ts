// Deep audit round 4 of Mail (PIM4-P0-1, PIM4-P1-1, PIM4-P0-4), against the real PHP server (server/api/mail.php) on a
// throw-away data folder and the project's stand-in mail server (test/fake-mail.mjs) on 127.0.0.1:
//  - a message the sending server took is answered "sent", even when the send-ids file is held by another program
//    just then (a virus scanner, a sync client), and Send again still never sends it twice;
//  - with that file held before the send, nothing goes and the answer says "try again" in words, never an empty 500;
//  - a draft's number is the one the server gave it, or the message carrying its own Message-ID, never the highest
//    number in Drafts: another mail program adding to Drafts meanwhile must not lose its message at the next save.
// Needs PHP (PHP_BIN, or "php" on the PATH). The held-file tests hold a file with Windows file sharing (PowerShell).
// Ports: 3730 for PHP, 3731-3737 for the stand-ins.
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmdirSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

type Msg = { uid: number; raw: string; flags: Set<string>; date: Date };
type Box = { validity: number; next: number; msgs: Msg[] };
type Fake = { boxes: Record<string, Box>; delivered: Array<{ raw: string }>; hooks: { afterAppend: ((folder: string, box: Box) => void) | null }; close(): Promise<unknown> };
const { startFakeMail, USER, PASS } = (await import(new URL('./fake-mail.mjs', import.meta.url).href)) as {
  startFakeMail(p: { imap: number; smtp: number; caps?: string; searchHeader?: boolean }): Promise<Fake>;
  USER: string;
  PASS: string;
};

const noPhp = !hasPhp && 'no PHP';
const noWin = process.platform !== 'win32' && 'holds a file with Windows file sharing';
const PORT = 3730;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-audit4-mail-send-');
const ALLOW = [3731, 3732, 3733, 3734, 3735, 3736, 3737].map(p => `127.0.0.1:${p}`).join(',');
let php: ChildProcess;
let cookie = '';
let ownerId = '';
let plus: Fake; // with UIDPLUS (says the number an APPEND got)
let older: Fake; // without UIDPLUS: the draft is found by its Message-ID
let loose: Fake; // without UIDPLUS, and its search ignores HEADER (answers every message)
let relay: Server;
let holdBeforeAnswer: (() => Promise<void>) | null = null;
let holdFailed: unknown = null; // the holding program could not start: the test says so instead of waiting

async function call(path: string, body: unknown): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON: the test says so */ }
  return { status: res.status, json, text };
}

const account = (imap: number, smtp: number) => ({ user: USER, password: PASS, imap: { host: '127.0.0.1', port: imap, security: 'none' }, smtp: { host: '127.0.0.1', port: smtp, security: 'none' } });
const send = (sendId: string, smtp = 3732, extra: Record<string, unknown> = {}) => call('mail.php?op=send', {
  account: account(3731, smtp), from: USER, fromName: 'Me', to: ['ann@example.org'], cc: [], bcc: [], names: {}, subject: `Hello ${sendId}`, text: 'Body', sentFolder: 'Sent', sendId, ...extra,
});
const idsFile = () => join(data, 'accounts', 'mail', `${ownerId}-sent-ids.json`);
const onceFiles = () => readdirSync(join(data, 'accounts', 'mail')).filter(f => f.includes('-sent-once-'));

/** Holds a file open from another program with no sharing, as a virus scanner or sync client can. Resolves once held. */
async function hold(path: string, seconds = 20): Promise<() => Promise<void>> {
  const ps = `$f = [System.IO.File]::Open('${path.replace(/'/g, "''")}', 'Open', 'ReadWrite', [System.IO.FileShare]::None); 'held'; [Console]::Out.Flush(); Start-Sleep -Seconds ${seconds}; $f.Close()`;
  const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise<void>((done, fail) => {
    p.stdout!.on('data', d => String(d).includes('held') && done());
    p.once('exit', c => fail(new Error('the holding program stopped early: ' + c)));
  });
  return async () => {
    if (p.exitCode === null && p.signalCode === null) {
      const gone = new Promise(r => p.once('exit', r));
      p.kill();
      await gone;
    }
  };
}

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  plus = await startFakeMail({ imap: 3731, smtp: 3732 });
  older = await startFakeMail({ imap: 3734, smtp: 3735, caps: '' });
  loose = await startFakeMail({ imap: 3736, smtp: 3737, caps: '', searchHeader: false });
  for (const f of [plus, older, loose]) f.boxes.Drafts = { validity: 9, next: 1, msgs: [] };
  // A relay to the stand-in's SMTP on 3733: when set, the server's answer to the end of the message ("250 ... queued",
  // the message has been taken) is passed on only after holdBeforeAnswer has run.
  relay = createServer(client => {
    const up = connect(3732, '127.0.0.1');
    client.on('data', d => up.write(d));
    up.on('data', d => {
      const hook = holdBeforeAnswer;
      if (hook && /^250 OK queued/im.test(d.toString('latin1'))) {
        holdBeforeAnswer = null;
        void hook().catch(e => { holdFailed = e; }).then(() => client.write(d));
      } else client.write(d);
    });
    client.on('error', () => up.destroy());
    up.on('error', () => client.destroy());
    client.on('close', () => up.end());
  });
  await new Promise<void>(r => relay.listen(3733, '127.0.0.1', r));
  php = spawn(PHP, [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0', '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models-dir'), DESKTOP_TEST_CAPTCHA: '1', DESKTOP_MAIL_ALLOW_HOSTS: ALLOW, DESKTOP_MAIL_ALLOW_PLAIN: '1' },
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
  const set = await call('auth.php?op=setup', { name: 'owner', password: randomUUID() });
  assert.equal(set.status, 200, set.text);
  ownerId = set.json.user.id;
  const first = await send('aaaaaaaa-0001');
  assert.equal(first.json?.sent, true, first.text); // the send-ids file now exists
});

after(async () => {
  php?.kill();
  relay?.close();
  await Promise.all([plus, older, loose].map(f => f?.close()));
});

test('PIM4-P0-1: a message the sending server took is answered "sent" though the send-ids file is held just then, and Send again does not send it twice', { skip: noPhp || noWin }, async () => {
  const before = plus.delivered.length;
  let letGo: (() => Promise<void>) | null = null;
  holdBeforeAnswer = async () => { letGo = await hold(idsFile()); };
  const r = await send('bbbbbbbb-0001', 3733);
  try {
    assert.equal(holdFailed, null, `the file could not be held: ${holdFailed}`);
    assert.equal(plus.delivered.length - before, 1, 'the message went out once');
    assert.equal(r.status, 200, `HTTP ${r.status} ${JSON.stringify(r.text)}`);
    assert.equal(r.json?.sent, true, r.text);
    assert.equal(r.json?.copy, 'saved', r.text);
    assert.equal(r.json?.note, undefined, 'noted in a file of its own, so Send again is still answered: no warning needed');
    assert.equal(onceFiles().length, 1, 'the answer is noted in a file of its own meanwhile');
  } finally {
    await (letGo as (() => Promise<void>) | null)?.();
  }
  const again = await send('bbbbbbbb-0001', 3733);
  assert.equal(plus.delivered.length - before, 1, `Send again sent it a second time: ${again.text}`);
  assert.equal(again.json?.sent, true, again.text);
  assert.equal(again.json?.again, true, again.text);
  assert.deepEqual(onceFiles(), [], 'the file of its own is taken into the send-ids file and removed');
  const third = await send('bbbbbbbb-0001');
  assert.equal(third.json?.again, true, 'still answered from the send-ids file');
});

test('PIM4-P0-1: when the send cannot be noted anywhere, it is still answered "sent", with words that stop a blind Send again; Send again is refused', { skip: noPhp || noWin }, async () => {
  const id = 'bbbbbbbb-0002';
  const blocker = join(data, 'accounts', 'mail', `${ownerId}-sent-once-${id}.json`);
  mkdirSync(blocker); // a folder where its own file would go: that write fails too
  const before = plus.delivered.length;
  let letGo: (() => Promise<void>) | null = null;
  holdBeforeAnswer = async () => { letGo = await hold(idsFile()); };
  try {
    const r = await send(id, 3733);
    await (letGo as (() => Promise<void>) | null)?.();
    assert.equal(holdFailed, null, `the file could not be held: ${holdFailed}`);
    assert.equal(plus.delivered.length - before, 1);
    assert.equal(r.status, 200, `HTTP ${r.status} ${JSON.stringify(r.text)}`);
    assert.equal(r.json?.sent, true, r.text);
    assert.match(String(r.json?.note), /do not send it again/i, r.text);
    const again = await send(id, 3733);
    assert.equal(again.status, 409, again.text);
    assert.equal(again.json?.maybeSent, true, again.text);
    assert.equal(plus.delivered.length - before, 1, 'not sent twice');
  } finally {
    await (letGo as (() => Promise<void>) | null)?.();
    rmdirSync(blocker);
  }
});

test('PIM4-P1-1: with the send-ids file held before the send, nothing goes and the answer is a worded "try again" (503), not an empty 500', { skip: noPhp || noWin }, async () => {
  const before = plus.delivered.length;
  const letGo = await hold(idsFile());
  let r;
  try {
    r = await send('cccccccc-0001');
  } finally {
    await letGo();
  }
  assert.equal(plus.delivered.length, before, 'nothing was sent');
  assert.equal(r.status, 503, `HTTP ${r.status} ${JSON.stringify(r.text)}`);
  assert.match(String(r.json?.error), /not sent.*try again/i, r.text);
  const later = await send('cccccccc-0001');
  assert.equal(later.json?.sent, true, `once the file is free, the same message sends: ${later.text}`);
  assert.equal(plus.delivered.length, before + 1);
});

/** Saves a draft twice while another mail program adds its own draft to Drafts between the first save's APPEND and
 *  what follows; the second save replaces the first. The other program's draft must still be there. */
async function draftRace(fake: Fake, imap: number, smtp: number): Promise<string[]> {
  const drafts = fake.boxes.Drafts;
  drafts.msgs = [];
  let once = true;
  fake.hooks.afterAppend = (folder, box) => {
    if (folder !== 'Drafts' || !once) return;
    once = false;
    box.msgs.push({ uid: box.next++, raw: 'From: me@example.test\r\nSubject: phone draft\r\nMessage-ID: <phone@example.test>\r\n\r\nfrom the phone\r\n', flags: new Set(['\\Draft']), date: new Date() });
  };
  const save = (text: string, replace: number) => call('mail.php?op=draft', { account: account(imap, smtp), from: USER, to: ['ann@example.org'], subject: 'draft one', text, folder: 'Drafts', replace });
  const d1 = await save('v1', 0);
  assert.equal(d1.json?.saved, true, d1.text);
  const mine = drafts.msgs.find(m => /Subject: draft one/.test(m.raw));
  assert.equal(d1.json?.uid, mine?.uid, `the draft's number is its own copy's, not the newest in Drafts: ${d1.text}`);
  const d2 = await save('v2', d1.json.uid);
  assert.equal(d2.json?.saved, true, d2.text);
  fake.hooks.afterAppend = null;
  return drafts.msgs.map(m => /Subject: (.*)/.exec(m.raw)?.[1] ?? '');
}

test('PIM4-P0-4: with UIDPLUS, the draft is the number the server gave it; another program\'s draft added meanwhile is kept', { skip: noPhp }, async () => {
  const subjects = await draftRace(plus, 3731, 3732);
  assert.deepEqual(subjects.sort(), ['draft one', 'phone draft']);
});

test('PIM4-P0-4: without UIDPLUS, the draft is found by its own Message-ID; another program\'s draft added meanwhile is kept', { skip: noPhp }, async () => {
  const subjects = await draftRace(older, 3734, 3735);
  assert.deepEqual(subjects.sort(), ['draft one', 'phone draft']);
});

test('PIM4-P0-4: a server whose search ignores the Message-ID still cannot make another message count as the draft', { skip: noPhp }, async () => {
  const subjects = await draftRace(loose, 3736, 3737);
  assert.deepEqual(subjects.sort(), ['draft one', 'phone draft']);
});

test('PIM4-P0-4: a draft that cannot be found again is answered as number 0, and the copy saved before it is kept, not deleted', { skip: noPhp }, async () => {
  const drafts = older.boxes.Drafts;
  drafts.msgs = [];
  const save = (text: string, replace: number) => call('mail.php?op=draft', { account: account(3734, 3735), from: USER, to: ['ann@example.org'], subject: 'kept draft', text, folder: 'Drafts', replace });
  const d1 = await save('v1', 0);
  assert.ok(d1.json?.uid > 0, d1.text);
  // The server keeps the next copy without its Message-ID line (as a broken server might): it cannot be proved ours.
  older.hooks.afterAppend = (_f, box) => { const m = box.msgs.at(-1)!; m.raw = m.raw.replace(/^Message-ID:.*\r\n/mi, ''); };
  const d2 = await save('v2', d1.json.uid);
  older.hooks.afterAppend = null;
  assert.equal(d2.json?.saved, true, d2.text);
  assert.equal(d2.json?.uid, 0, d2.text);
  assert.equal(drafts.msgs.length, 2, 'the earlier copy stays (a duplicate, not a loss)');
});

test('mail.php answers every error it does not catch in words (503 "try again" for a held file, else 500), never an empty 500', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'server', 'api', 'mail.php'), 'utf8');
  const handler = /set_exception_handler\(static function \(Throwable \$error\): void \{([\s\S]*?)\n\}\);/.exec(src)?.[1] ?? '';
  assert.match(handler, /AuthFileUnreadable[\s\S]*api_fail\(503,[\s\S]*api_fail\(500,/);
  assert.ok(src.indexOf('set_exception_handler(') < src.indexOf('api_guard();'), 'set before anything that can throw');
});
