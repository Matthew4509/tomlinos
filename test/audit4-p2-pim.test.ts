// Audit round 4, Mail and Contacts, the lesser (P2) faults:
// PIM4-P2-1 the copy put in Sent had no Bcc line, so the sender could not see later who had a blind copy (Thunderbird
//   and Outlook keep it). The message sent still never names them.
// PIM4-P2-2 renaming a contact wrote its N line with the whole name as the family name, so the first/family split was
//   lost for phones that sort by surname.
// PIM4-P2-4 a message number of 1e30 logged a PHP warning (and was read as another number).
// Mail runs against the real PHP server on a throw-away data folder and the project's stand-in mail server
// (test/fake-mail.mjs) on 127.0.0.1. Needs PHP (PHP_BIN, or "php" on the PATH) for those; the Contacts tests need none.
// Ports: 3976 for PHP, 3977 and 3978 for the stand-in.
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, extFlags, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';
import { parseVcf, writeVcf } from '../src/core/vcard.ts';
import { sorter } from '../src/apps/contacts.ts';

type Box = { validity: number; next: number; msgs: Array<{ uid: number; raw: string }> };
type Fake = { boxes: Record<string, Box>; delivered: Array<{ raw: string }>; close(): Promise<unknown> };
const { startFakeMail, USER, PASS } = (await import(new URL('./fake-mail.mjs', import.meta.url).href)) as {
  startFakeMail(p: { imap: number; smtp: number }): Promise<Fake>;
  USER: string;
  PASS: string;
};

const noPhp = !hasPhp && 'no PHP';
const PORT = 3976;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-p2-pim-');
const errorLog = join(data, 'php-error.log');
let php: ChildProcess | undefined;
let fake: Fake | undefined;
let cookie = '';

async function call(path: string, body: unknown): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${BASE}/api/${path}`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON: the test says so */ }
  return { status: res.status, json, text };
}
const account = { user: USER, password: PASS, imap: { host: '127.0.0.1', port: 3977, security: 'none' }, smtp: { host: '127.0.0.1', port: 3978, security: 'none' } };

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  fake = await startFakeMail({ imap: 3977, smtp: 3978 });
  php = spawn(PHP, [...extFlags('openssl', 'mbstring', 'curl'), '-d', 'display_errors=0', '-d', 'log_errors=1', '-d', `error_log=${errorLog}`, '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models-dir'), DESKTOP_MAIL_ALLOW_HOSTS: '127.0.0.1:3977,127.0.0.1:3978', DESKTOP_MAIL_ALLOW_PLAIN: '1' },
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
});

after(async () => {
  php?.kill();
  await fake?.close();
});

// ---- PIM4-P2-1 ------------------------------------------------------------------------------------------------------

test('PIM4-P2-1: the copy in Sent names who had a blind copy; the message sent does not', { skip: noPhp }, async () => {
  const subject = `Bcc check ${randomUUID()}`;
  const r = await call('mail.php?op=send', {
    account, from: USER, fromName: 'Me', to: ['ann@example.org'], cc: [], bcc: ['bea@example.org', 'cy@example.org'], names: { 'bea@example.org': 'Bea Example' },
    subject, text: 'Body', sentFolder: 'Sent', sendId: randomUUID(),
  });
  assert.equal(r.json?.sent, true, r.text);
  assert.equal(r.json?.copy, 'saved', r.text);
  const out = fake!.delivered.find(d => d.raw.includes(subject));
  assert.ok(out, 'delivered');
  assert.doesNotMatch(out!.raw, /^Bcc:/im, 'the message sent names its blind copies');
  const copy = fake!.boxes.Sent.msgs.find(m => m.raw.includes(subject));
  assert.ok(copy, 'a copy in Sent');
  const head = copy!.raw.split('\r\n\r\n')[0];
  assert.match(head, /\r\nBcc: (?:"?Bea Example"? )?<?bea@example\.org>?,\r\n cy@example\.org\r\nSubject: /, `the Sent copy's headers:\n${head}`);
  // The same message: one Message-ID.
  const id = (raw: string) => /^Message-ID: (\S+)/im.exec(raw)?.[1];
  assert.ok(id(out!.raw));
  assert.equal(id(copy!.raw), id(out!.raw));
});

test('PIM4-P2-1: a message with no blind copy is kept in Sent exactly as sent', { skip: noPhp }, async () => {
  const subject = `No Bcc ${randomUUID()}`;
  const r = await call('mail.php?op=send', { account, from: USER, fromName: 'Me', to: ['ann@example.org'], cc: [], bcc: [], names: {}, subject, text: 'Body', sentFolder: 'Sent', sendId: randomUUID() });
  assert.equal(r.json?.copy, 'saved', r.text);
  const copy = fake!.boxes.Sent.msgs.find(m => m.raw.includes(subject));
  assert.doesNotMatch(copy!.raw, /^Bcc:/im);
});

// ---- PIM4-P2-4 ------------------------------------------------------------------------------------------------------

test('PIM4-P2-4: a message number of 1e30 (or a port of 1e30) is refused in words and logs no PHP warning', { skip: noPhp }, async () => {
  const r = await call('mail.php?op=message', `{"account":${JSON.stringify(account)},"folder":"INBOX","uid":1e30}`);
  assert.equal(r.status, 400, r.text);
  const f = await call('mail.php?op=flag', `{"account":${JSON.stringify(account)},"folder":"INBOX","uids":[1e30, 2.5],"flag":"seen","on":true}`);
  assert.equal(f.status, 400, f.text);
  const p = await call('mail.php?op=folders', `{"account":{"user":"x","password":"y","imap":{"host":"127.0.0.1","port":1e30,"security":"none"},"smtp":{"host":"127.0.0.1","port":3978,"security":"none"}}}`);
  assert.equal(p.status, 400, p.text);
  // A whole number sent as text or as a number still works.
  const ok = await call('mail.php?op=list', { account, folder: 'INBOX', before: '5' });
  assert.equal(ok.status, 200, ok.text);
  const log = existsSync(errorLog) ? readFileSync(errorLog, 'utf8') : '';
  assert.doesNotMatch(log, /not representable as an int|Warning/i, log);
});

// ---- PIM4-P2-2 ------------------------------------------------------------------------------------------------------

const card = (...lines: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', 'UID:p2-pim-1', ...lines, 'END:VCARD', ''].join('\r\n');
const nLine = (text: string) => /\r\nN:([^\r]*)/.exec(text)?.[1];

test('PIM4-P2-2: a renamed contact keeps its family name, or its first name, where the new name still shows it', () => {
  const file = card('FN:Ann Lee', 'N:Lee;Ann;;;');
  const rename = (name: string) => {
    const [c] = parseVcf(file);
    return writeVcf([{ ...c, name }], file);
  };
  // A new first name (or one with a middle name): the family name is kept.
  assert.equal(nLine(rename('Annie Lee')), 'Lee;Annie;;;');
  assert.equal(nLine(rename('Ann Marie Lee')), 'Lee;Ann;Marie;;');
  // A new family name: the first name is kept.
  assert.equal(nLine(rename('Ann Lee-Smith')), 'Lee-Smith;Ann;;;');
  // A name that shows neither: no guess, the whole name as before.
  assert.equal(nLine(rename('Robin')), 'Robin;;;;');
  assert.equal(nLine(rename('Sam Okafor')), 'Sam Okafor;;;;');
  // Read back, the split is the card's own again.
  const [back] = parseVcf(rename('Ann Lee-Smith'));
  assert.equal(back.given, 'Ann');
  assert.equal(back.family, 'Lee-Smith');
});

test('PIM4-P2-2: a family name of several words is kept whole after a rename', () => {
  const file = card('FN:Jan van der Berg', 'N:van der Berg;Jan;;;');
  const [c] = parseVcf(file);
  assert.equal(nLine(writeVcf([{ ...c, name: 'Johan van der Berg' }], file)), 'van der Berg;Johan;;;');
});

test('PIM4-P2-2: sorted by family name, a renamed contact sorts under its new family name', () => {
  const [ann] = parseVcf(card('FN:Ann Lee', 'N:Lee;Ann;;;'));
  const renamed = { ...ann, name: 'Ann Zane' };
  const [bob] = parseVcf(card('FN:Bob Moss', 'N:Moss;Bob;;;').replace('p2-pim-1', 'p2-pim-2'));
  assert.deepEqual([renamed, bob].sort(sorter('last')).map(c => c.name), ['Bob Moss', 'Ann Zane']);
});
