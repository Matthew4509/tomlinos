// Deep audit round 3 of Mail (MAI3): the message reader (src/apps/mail/mime.ts) on mail as Gmail, Outlook, Apple Mail
// and Thunderbird write it, and the server's own mail client (server/lib/mailnet.php) run by PHP against small
// stand-in mail servers on 127.0.0.1 (ports 3443 and 3887, this unit's own). P0 tests fail until the fault is fixed;
// P1 and P2 tests are marked todo so the suite stays green.
// Run: node --test test/audit3-mail.test.ts   (PHP from PHP_BIN or the PATH; the PHP tests are skipped without it)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';
import { parseMessage } from '../src/apps/mail/mime.ts';

const root = join(import.meta.dirname, '..');
const enc = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));
const mail = (lines: string[]) => parseMessage(enc(lines.join('\r\n')));

// ---- PHP helpers ---------------------------------------------------------------------------------------------------

const work = join(process.env.MAI3_TMP ?? join(tmpdir(), 'tomlin-audit3', 'mail'), 'node-php');
let scriptN = 0;
function phpAsync(code: string, env: Record<string, string> = {}, timeout = 90000): Promise<unknown> {
  const dir = join(work, `run-${process.pid}-${++scriptN}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 't.php');
  writeFileSync(file, `<?php\nrequire ${JSON.stringify(join(root, 'server/lib/http.php'))};\nrequire ${JSON.stringify(join(root, 'server/lib/mailnet.php'))};\n${code}`);
  return new Promise((resolve, reject) => execFile(PHP, ['-d', 'display_errors=0', file], { env: { ...process.env, DESKTOP_DATA_DIR: dir, ...env }, encoding: 'utf8', timeout }, (error, out, err) => {
    if (error) reject(new Error(`${error.message}\n${err}`));
    else resolve(JSON.parse(out));
  }));
}

const SMTP_PORT = 3887;
const USER = 'me@example.test';
const PASS = 'stand-in-pass-77';

/**
 * A small SMTP stand-in: signs in USER/PASS, takes one message. `afterDot` ms pass before it answers the end of the
 * message (a server scanning a big message), `readRate` makes it read one chunk a second (a slow link).
 */
async function smtpStandIn(opts: { afterDot?: number; readRate?: boolean } = {}): Promise<{ delivered: string[]; close(): Promise<void> }> {
  const delivered: string[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer(sock => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    let buf = '';
    let data = false;
    sock.write('220 stand-in ready\r\n');
    if (opts.readRate) {
      // A slow link: one chunk (at most 64 KB) a second.
      const tick = setInterval(() => sock.resume(), 1000);
      sock.on('close', () => clearInterval(tick));
    }
    sock.on('data', chunk => {
      if (opts.readRate) sock.pause();
      buf += chunk.toString('latin1');
      for (;;) {
        if (data) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          delivered.push(buf.slice(0, end));
          buf = buf.slice(end + 5);
          data = false;
          setTimeout(() => sock.writable && sock.write('250 queued\r\n'), opts.afterDot ?? 0);
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const up = line.toUpperCase();
        if (up.startsWith('EHLO')) sock.write('250-stand-in\r\n250 AUTH PLAIN\r\n');
        else if (up.startsWith('AUTH PLAIN ')) sock.write('235 ok\r\n');
        else if (up.startsWith('MAIL FROM:') || up.startsWith('RCPT TO:')) sock.write('250 ok\r\n');
        else if (up === 'DATA') {
          data = true;
          sock.write('354 go ahead\r\n');
        } else if (up === 'QUIT') {
          sock.write('221 bye\r\n');
          sock.end();
        } else sock.write('502 unknown\r\n');
      }
    });
    sock.on('error', () => {});
  });
  await new Promise<void>(r => server.listen(SMTP_PORT, '127.0.0.1', r));
  return {
    delivered,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise(r => server.close(r));
    },
  };
}

const ENV = { DESKTOP_MAIL_ALLOW_HOSTS: `127.0.0.1:${SMTP_PORT}`, DESKTOP_MAIL_ALLOW_PLAIN: '1' };
const deliverPhp = (bodyBytes: number) => `
  $m = mail_build(['from' => ${JSON.stringify(USER)}, 'to' => ['ann@example.org'], 'cc' => [], 'subject' => 'Report', 'text' => str_repeat("A line of the report.\\n", max(1, intdiv(${bodyBytes}, 22))), 'attachments' => []]);
  $s = new Smtp('127.0.0.1', ${SMTP_PORT}, 'none', ${JSON.stringify(USER)}, ${JSON.stringify(PASS)});
  try { $s->deliver(${JSON.stringify(USER)}, ['ann@example.org'], $m); $r = 'sent'; } catch (MailError $e) { $r = 'error: ' . $e->getMessage(); }
  $s->quit();
  echo json_encode($r);`;

// ---- Sending (rule 2: sent once, never "not sent" when it went) ----------------------------------------------------

test('MAI3-P0-1: a message the sending server accepted after a pause (it scans big mail) is reported as sent, not as an error that invites sending it again', { skip: !hasPhp && 'no PHP', timeout: 120000 }, async () => {
  // RFC 5321 4.5.3.2.6 asks a client to wait up to 10 minutes for the answer to the final dot. The server reads with a
  // 15-second timeout, so a server that takes 16 seconds to scan the message has delivered it while the desktop says
  // "Not sent ... took too long", the person presses Send again, and it goes twice.
  const smtp = await smtpStandIn({ afterDot: 16000 });
  try {
    const r = await phpAsync(deliverPhp(2000), ENV);
    assert.equal(smtp.delivered.length, 1, 'the stand-in received the message');
    assert.equal(r, 'sent', `the server took the message, but the desktop reported: ${r}`);
  } finally {
    await smtp.close();
  }
});

test('MAI3-P1-1: a 3 MB message on a slow sending link is not given up as "took too long" (15-second read wait, 25-second limit on the whole conversation)', { todo: 'P1', skip: !hasPhp && 'no PHP', timeout: 120000 }, async () => {
  // MailLine's deadline is 25 s from connecting, for the whole SMTP talk. 18 MB of attachments needs about 8 Mbit/s
  // to fit; on a slower uplink every big send fails, and the message given talks about a full folder.
  const smtp = await smtpStandIn({ readRate: true });
  try {
    const r = String(await phpAsync(deliverPhp(3 * 1024 * 1024), ENV));
    assert.equal(r, 'sent', r);
  } finally {
    await smtp.close();
  }
});

// ---- Where the server may connect (rule 4), guard tests: these pass now --------------------------------------------

test('MAI3 guard: special-purpose and look-alike addresses are refused before any connection; a .invalid name is not found', { skip: !hasPhp && 'no PHP' }, async () => {
  const r = await phpAsync(`
    $out = [];
    foreach (['0.0.0.0', '255.255.255.255', '224.0.0.1', '198.18.0.1', '192.0.0.8', '::', '::ffff:a9fe:a9fe', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b:1::a9fe:a9fe', 'fec0::1', '2001:db8::1', '2001::a9fe:a9fe', 'mail.example.invalid'] as $h) {
      try { mail_resolve($h, 993, 'ssl'); $out[$h] = 'allowed'; } catch (MailError $e) { $out[$h] = 'refused'; }
    }
    echo json_encode($out);`) as Record<string, string>;
  for (const [host, v] of Object.entries(r)) assert.equal(v, 'refused', host);
});

// ---- Reading: mail from Gmail, Outlook, Apple Mail, Thunderbird (rule 7) --------------------------------------------

test('MAI3 guard: Gmail, Outlook and Thunderbird mail decodes as those programs show it', () => {
  // Gmail: alternative inside mixed, a file name as an encoded word.
  let m = mail(['From: =?UTF-8?Q?J=C3=BCrgen_M=C3=BCller?= <jm@example.org>', 'Subject: =?UTF-8?B?UmU6IEdyw7zDn2U=?=', 'Content-Type: multipart/mixed; boundary="000000000000abc"', '',
    '--000000000000abc', 'Content-Type: multipart/alternative; boundary="000000000000def"', '', '--000000000000def', 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: quoted-printable', '', 'Gr=C3=BC=C3=9Fe', '',
    '--000000000000def', 'Content-Type: text/html; charset="UTF-8"', 'Content-Transfer-Encoding: quoted-printable', '', '<div dir=3D"ltr">Gr=C3=BC=C3=9Fe</div>', '', '--000000000000def--',
    '--000000000000abc', 'Content-Type: application/pdf; name="=?UTF-8?B?UmVjaG51bmcgw5Z6LnBkZg==?="', 'Content-Disposition: attachment; filename="=?UTF-8?B?UmVjaG51bmcgw5Z6LnBkZg==?="', 'Content-Transfer-Encoding: base64', '', 'JVBERi0=', '--000000000000abc--', '']);
  assert.equal(m.from[0].name, 'Jürgen Müller');
  assert.equal(m.subject, 'Re: Grüße');
  assert.equal(m.text?.trim(), 'Grüße');
  assert.match(m.html ?? '', /Grüße/);
  assert.deepEqual(m.attachments.map(a => a.name), ['Rechnung Öz.pdf']);
  // Outlook: Latin-1 quoted-printable, an RFC 2231 file name split in two.
  m = mail(['Subject: =?iso-8859-1?Q?Gr=FC=DFe_aus_M=FCnchen?=', 'Content-Type: multipart/mixed; boundary="_004_"', '', '--_004_', 'Content-Type: text/plain; charset="iso-8859-1"', 'Content-Transfer-Encoding: quoted-printable', '', 'Gr=FC=DFe =80', '--_004_',
    'Content-Type: application/pdf;', '\tname="x.pdf"', 'Content-Disposition: attachment;', "\tfilename*0*=iso-8859-1''Gr%FC%DFe%20aus%20;", '\tfilename*1*=M%FCnchen.pdf', 'Content-Transfer-Encoding: base64', '', 'JVBE', '--_004_--']);
  assert.equal(m.subject, 'Grüße aus München');
  assert.equal(m.text?.trim(), 'Grüße €', 'iso-8859-1 is read as Windows-1252, as Thunderbird does');
  assert.deepEqual(m.attachments.map(a => a.name), ['Grüße aus München.pdf']);
  // Thunderbird / Japanese: ISO-2022-JP header and body.
  m = mail(['Subject: =?ISO-2022-JP?B?GyRCJDMkcyRLJEEkTxsoQg==?=', 'Content-Type: text/plain; charset=ISO-2022-JP', 'Content-Transfer-Encoding: 7bit', '', '\x1b$B$3$s$K$A$O\x1b(B']);
  assert.equal(m.subject, 'こんにちは');
  assert.equal(m.text, 'こんにちは');
});

test('MAI3-P1-2: Apple Mail HTML with a picture in the middle shows the words after the picture, not an "attachment-2" file', { todo: 'P1' }, () => {
  // Apple Mail sends a picture placed inside the text as text/html, the picture, then more text/html, all in one
  // multipart/mixed. Thunderbird shows all three in order; here only the first HTML part is the letter and the rest of
  // it is offered as a file named attachment-2.
  const m = mail(['Content-Type: multipart/alternative; boundary="Apple-Mail=_A1"', '', '--Apple-Mail=_A1', 'Content-Type: text/plain; charset=us-ascii', '', 'Before', '', 'After the picture', '--Apple-Mail=_A1',
    'Content-Type: multipart/mixed; boundary="Apple-Mail=_A2"', '', '--Apple-Mail=_A2', 'Content-Type: text/html; charset=us-ascii', '', '<html><body>Before</body></html>', '--Apple-Mail=_A2',
    'Content-Disposition: inline; filename="p.jpg"', 'Content-Type: image/jpeg; name="p.jpg"', 'Content-Transfer-Encoding: base64', '', '/9j/', '--Apple-Mail=_A2', 'Content-Type: text/html; charset=us-ascii', '',
    '<html><body>After the picture</body></html>', '--Apple-Mail=_A2--', '--Apple-Mail=_A1--', '']);
  assert.match(m.html ?? '', /After the picture/);
  assert.ok(!m.attachments.some(a => a.type === 'text/html'), 'no part of the letter is offered as a file');
});

test('MAI3-P1-3: a message with more than 300 parts lists every attachment, or says some were left out (now cut silently)', { todo: 'P1' }, () => {
  const parts: string[] = [];
  for (let i = 1; i <= 305; i++) parts.push('--B', `Content-Type: image/jpeg; name="photo${i}.jpg"`, `Content-Disposition: attachment; filename="photo${i}.jpg"`, 'Content-Transfer-Encoding: base64', '', '/9j/');
  const m = mail(['Content-Type: multipart/mixed; boundary="B"', '', '--B', 'Content-Type: text/plain', '', 'All the photos.', ...parts, '--B--', '']);
  assert.equal(m.attachments.length, 305, `${m.attachments.length} of 305 photos listed, with nothing saying so`);
});

test('MAI3-P2-1: format=flowed text (Apple Mail, Thunderbird) is joined back into paragraphs, and delsp=yes joins without the space', { todo: 'P2' }, () => {
  const m = mail(['Content-Type: text/plain; charset=utf-8; format=flowed; delsp=yes', '', 'A long line the sender wr', 'apped for sending.', '', 'Next paragraph.']);
  assert.equal(m.text, 'A long line the sender wrapped for sending.\r\n\r\nNext paragraph.'.replace(/\r\n/g, '\r\n'));
});

test('MAI3-P2-2: quoted-printable soft line breaks with trailing blanks, 8-bit text with no charset, and a commented charset read as Thunderbird reads them', { todo: 'P2' }, () => {
  assert.equal(mail(['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', 'one=  ', 'two']).text, 'onetwo');
  assert.equal(mail(['Content-Type: text/plain', '', 'caf\xe9']).text, 'café');
  assert.equal(mail(['Content-Type: text/plain; charset="utf-8" (sent by an old gateway)', '', 'caf\xc3\xa9']).text, 'café');
});

test('MAI3 guard: crafted structures finish quickly (deep nesting, 200,000 parts, a 5 MB header, a 2 MB unclosed quote)', () => {
  const t = Date.now();
  mail([Array.from({ length: 5000 }, (_, i) => `Content-Type: multipart/mixed; boundary="b${i}"\r\n\r\n--b${i}`).join('\r\n')]);
  mail(['Content-Type: multipart/mixed; boundary=B', '', '--B\r\n\r\nx\r\n'.repeat(200000) + '--B--']);
  mail(['Subject: ' + 'a'.repeat(5_000_000), '', 'body']);
  mail(['From: "' + 'a'.repeat(2_000_000), '', 'x']);
  assert.ok(Date.now() - t < 15000, `took ${Date.now() - t} ms`);
});
