// Mail and a folder the mail server renumbered (a new UIDVALIDITY, after a move or a repair there), against the real PHP
// server (server/api/mail.php) and the project's stand-in mail server (test/fake-mail.mjs) on 127.0.0.1:
//  - Save draft deletes the old copy only while Drafts keeps the numbering it was numbered under: renumbered, the old
//    copy is kept (a duplicate), never another draft that now has its number;
//  - Delete, Move and Flag by number are refused, with nothing changed, when the page's numbering is out of date;
//  - a page that sends no numbering (an older page) is answered as before.
// Needs PHP (PHP_BIN, or "php" on the PATH). Ports: PHP on a free port, the stand-in on 3591 and 3592.
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { extFlags, hasPhp } from './php-bin.ts';
import { startPhp } from './php-server.ts';
import { tempDir } from './tmp.ts';

type Msg = { uid: number; raw: string; flags: Set<string>; date: Date };
type Box = { validity: number; next: number; msgs: Msg[] };
type Fake = { boxes: Record<string, Box>; close(): Promise<unknown> };
const { startFakeMail, USER, PASS } = (await import(new URL('./fake-mail.mjs', import.meta.url).href)) as {
  startFakeMail(p: { imap: number; smtp: number }): Promise<Fake>;
  USER: string;
  PASS: string;
};

const noPhp = !hasPhp && 'no PHP';
let BASE = '';
const data = tempDir('desktop-mail-renumbered-');
let php: ChildProcess;
let cookie = '';
let fake: Fake;

async function call(op: string, body: Record<string, unknown>): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${BASE}/api/${op.includes('.php') ? op : 'mail.php?op=' + op}`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}
const account = { user: USER, password: PASS, imap: { host: '127.0.0.1', port: 3591, security: 'none' }, smtp: { host: '127.0.0.1', port: 3592, security: 'none' } };
const msg = (subject: string) => [`From: ${USER}`, 'To: ann@example.org', `Subject: ${subject}`, `Message-ID: <${randomUUID()}@x>`, 'Content-Type: text/plain', '', `${subject} words.`].join('\r\n');
const box = (msgs: string[], validity: number): Box => ({ validity, next: msgs.length + 1, msgs: msgs.map((raw, i) => ({ uid: i + 1, raw, flags: new Set<string>(), date: new Date() })) });
const subjects = (name: string) => fake.boxes[name].msgs.map(m => /Subject: (.*)/.exec(m.raw)?.[1]);
const draftBody = (extra: Record<string, unknown>) => ({ account, from: USER, fromName: 'Me', to: ['ann@example.org'], cc: [], bcc: [], names: {}, subject: 'Mine', text: 'My words', folder: 'Drafts', ...extra });

before(async () => {
  if (noPhp) return;
  fake = await startFakeMail({ imap: 3591, smtp: 3592 });
  ({ proc: php, base: BASE } = await startPhp({ args: [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0'], env: { DESKTOP_DATA_DIR: data, DESKTOP_TEST_CAPTCHA: '1', DESKTOP_MAIL_ALLOW_HOSTS: '127.0.0.1:3591,127.0.0.1:3592', DESKTOP_MAIL_ALLOW_PLAIN: '1' } }));
  const set = await call('auth.php?op=setup', { name: 'owner', password: randomUUID() });
  assert.equal(set.status, 200, set.text);
});
after(async () => {
  php?.kill();
  await fake?.close();
});

test('Save draft replaces its old copy while Drafts keeps its numbering, and answers the numbering', { skip: noPhp }, async () => {
  fake.boxes.Drafts = box([msg('Mine')], 11);
  const listed = await call('list', { account, folder: 'Drafts' });
  assert.equal(listed.json.validity, 11);
  const r = await call('draft', draftBody({ replace: 1, validity: 11 }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.validity, 11);
  assert.deepEqual(subjects('Drafts'), ['Mine'], 'the old copy is replaced by the new one');
});

test('Save draft keeps every draft when Drafts was renumbered since the draft was opened', { skip: noPhp }, async () => {
  // The page opened "Mine" as number 1 under numbering 21; the server then renumbered Drafts (22), and number 1 is now
  // another program's draft, "Theirs".
  fake.boxes.Drafts = box([msg('Theirs'), msg('Mine')], 22);
  const r = await call('draft', draftBody({ replace: 1, validity: 21 }));
  assert.equal(r.status, 200, r.text);
  assert.ok(subjects('Drafts').includes('Theirs'), `another draft was deleted: ${subjects('Drafts').join(', ')}`);
});

test('Delete, Move and Flag by number are refused, changing nothing, when the folder was renumbered', { skip: noPhp }, async () => {
  fake.boxes.INBOX = box([msg('One'), msg('Two')], 32);
  fake.boxes.Trash = box([], 5);
  for (const [op, extra] of [['delete', { trash: 'Trash' }], ['move', { to: 'Trash' }], ['flag', { flag: 'flagged', on: true }]] as const) {
    const r = await call(op, { account, folder: 'INBOX', uids: [1], validity: 31, ...extra });
    assert.equal(r.status, 409, `${op}: ${r.text}`);
    assert.equal(r.json.renumbered, true, op);
  }
  assert.deepEqual(subjects('INBOX'), ['One', 'Two']);
  assert.equal(fake.boxes.INBOX.msgs[0].flags.has('\\Flagged'), false);
  assert.equal(fake.boxes.Trash.msgs.length, 0);
});

test('with the right numbering, or none sent (an older page), Delete works as before', { skip: noPhp }, async () => {
  fake.boxes.INBOX = box([msg('One'), msg('Two'), msg('Three')], 41);
  fake.boxes.Trash = box([], 5);
  assert.equal((await call('delete', { account, folder: 'INBOX', uids: [1], trash: 'Trash', validity: 41 })).status, 200);
  assert.equal((await call('delete', { account, folder: 'INBOX', uids: [2], trash: 'Trash' })).status, 200);
  assert.deepEqual(subjects('INBOX'), ['Three']);
});

test('a send id that is not text is refused (it would turn off the guard against sending twice), and nothing is sent', { skip: noPhp }, async () => {
  const before = (fake as unknown as { delivered: unknown[] }).delivered.length;
  const r = await call('send', { account, from: USER, fromName: 'Me', to: ['ann@example.org'], cc: [], bcc: [], names: {}, subject: 'Twice?', text: 'Body', sentFolder: 'Sent', sendId: ['aaaaaaaa-0001'] });
  assert.equal(r.status, 400, r.text);
  assert.equal((fake as unknown as { delivered: unknown[] }).delivered.length, before);
});
