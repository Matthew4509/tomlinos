// MAI3-P1-1: the server's mail client gave every conversation 25 seconds from connecting, so a big message on a slow
// but working link was given up as "taking too long". The wait now starts again each time data moves; a server that
// stops part way is told apart in plain words, and one that only trickles is stopped after the longest a conversation
// may take. Run by PHP against a small IMAP stand-in on 127.0.0.1 (port 3963, this file's own).
// Run: node --test test/audit4-l5-mail-deadline.test.ts   (PHP from PHP_BIN or the PATH; skipped without it)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PHP, hasPhp } from './php-bin.ts';

const root = join(import.meta.dirname, '..');
const PORT = 3963;
const USER = `user-${randomUUID()}@example.test`;
const PASS = randomBytes(18).toString('base64url');
const ENV = { DESKTOP_MAIL_ALLOW_HOSTS: `127.0.0.1:${PORT}`, DESKTOP_MAIL_ALLOW_PLAIN: '1' };

const work = join(tmpdir(), 'tomlinos-l-pim', 'mail-deadline');
let n = 0;
function phpAsync(code: string, timeout = 110000): Promise<unknown> {
  const dir = join(work, `run-${process.pid}-${++n}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 't.php');
  writeFileSync(file, `<?php\nrequire ${JSON.stringify(join(root, 'server/lib/http.php'))};\nrequire ${JSON.stringify(join(root, 'server/lib/mailnet.php'))};\n${code}`);
  return new Promise((resolve, reject) => execFile(PHP, ['-d', 'display_errors=0', file], { env: { ...process.env, DESKTOP_DATA_DIR: dir, ...ENV }, encoding: 'utf8', timeout }, (error, out, err) => {
    if (error) reject(new Error(`${error.message}\n${err}`));
    else resolve(JSON.parse(out));
  }));
}

/**
 * An IMAP stand-in that signs in USER/PASS and answers UID FETCH with one message of `size` bytes, sent `chunk` bytes
 * every `every` ms (a slow link); with `stopAt` it stops sending after that many bytes and keeps the connection open.
 * With `raw` it is not IMAP: it greets with "ready" and answers any line with the bytes alone. Some machines' security
 * software holds back an IMAP message until the whole of it has come (to scan it), which hides a stall or a trickle
 * from the client; the raw form lets the connection's own waits be tested there too.
 */
async function imapStandIn(opts: { size: number; chunk: number; every: number; stopAt?: number; raw?: boolean }): Promise<{ close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  const timers = new Set<NodeJS.Timeout>();
  const body = Buffer.alloc(opts.size, 'A');
  const trickle = (sock: Socket, after: string) => {
    let sent = 0;
    const tick = setInterval(() => {
      if (!sock.writable) return clearInterval(tick);
      if (opts.stopAt !== undefined && sent >= opts.stopAt) return;
      const piece = body.subarray(sent, Math.min(opts.size, sent + opts.chunk));
      sent += piece.length;
      sock.write(piece);
      if (sent >= opts.size) {
        clearInterval(tick);
        sock.write(after);
      }
    }, opts.every);
    timers.add(tick);
  };
  const server: Server = createServer(sock => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => {});
    sock.write(opts.raw ? 'ready\r\n' : '* OK stand-in ready\r\n');
    let buf = '';
    sock.on('data', data => {
      buf += data.toString('latin1');
      for (let nl = buf.indexOf('\r\n'); nl >= 0; nl = buf.indexOf('\r\n')) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const [tag, ...rest] = line.split(' ');
        const cmd = rest.join(' ').toUpperCase();
        if (opts.raw) trickle(sock, '');
        else if (cmd === 'CAPABILITY') sock.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR\r\n${tag} OK done\r\n`);
        else if (cmd.startsWith('AUTHENTICATE PLAIN ')) {
          const ok = Buffer.from(rest[2] ?? '', 'base64').toString() === `\0${USER}\0${PASS}`;
          sock.write(ok ? `${tag} OK signed in\r\n` : `${tag} NO wrong password\r\n`);
        } else if (cmd.startsWith('UID FETCH ')) {
          sock.write(`* 1 FETCH (UID 1 RFC822.SIZE ${opts.size} BODY[] {${opts.size}}\r\n`);
          trickle(sock, `)\r\n${tag} OK done\r\n`);
        } else if (cmd === 'LOGOUT') {
          sock.write(`* BYE\r\n${tag} OK bye\r\n`);
          sock.end();
        } else sock.write(`${tag} BAD unknown\r\n`);
      }
    });
  });
  await new Promise<void>(r => server.listen(PORT, '127.0.0.1', r));
  return {
    close: async () => {
      for (const t of timers) clearInterval(t);
      for (const s of sockets) s.destroy();
      await new Promise(r => server.close(r));
    },
  };
}

const fetchPhp = `
  $t = microtime(true);
  try {
    $i = new Imap('127.0.0.1', ${PORT}, 'none', ${JSON.stringify(USER)}, ${JSON.stringify(PASS)});
    $r = ['bytes' => strlen($i->message(1, true))];
  } catch (MailError $e) { $r = ['error' => $e->getMessage()]; }
  $r['seconds'] = round(microtime(true) - $t);
  echo json_encode($r);`;

/** The connection on its own (waits of `idle` and `longest` seconds), reading `size` bytes from the raw stand-in. */
const rawPhp = (idle: number, longest: number, size: number) => `
  $t = microtime(true);
  try {
    $c = new MailLine('127.0.0.1', ${PORT}, 'none', ${idle}, ${longest});
    $c->line();
    $c->write("go\\r\\n");
    $r = ['error' => '', 'bytes' => strlen($c->bytes(${size}))];
  } catch (MailError $e) { $r = ['error' => $e->getMessage()]; }
  $r['seconds'] = round(microtime(true) - $t);
  echo json_encode($r);`;

test('MAI3-P1-1: a big message on a slow but working link is fetched whole, past 25 seconds', { skip: !hasPhp && 'no PHP', timeout: 150000 }, async () => {
  // 1.5 MB at 48 KB a second: about 32 seconds, data moving all the time.
  const size = 1536 * 1024;
  const imap = await imapStandIn({ size, chunk: 48 * 1024, every: 1000 });
  try {
    const r = (await phpAsync(fetchPhp)) as { bytes?: number; error?: string; seconds: number };
    assert.equal(r.error, undefined, `given up after ${r.seconds} s: ${r.error}`);
    assert.equal(r.bytes, size);
    assert.ok(r.seconds > 25, `the stand-in should take over 25 s (took ${r.seconds} s)`);
  } finally {
    await imap.close();
  }
});

test('a server that stops sending part way is told in plain words, not as a dropped connection', { skip: !hasPhp && 'no PHP', timeout: 90000 }, async () => {
  const imap = await imapStandIn({ size: 512 * 1024, chunk: 64 * 1024, every: 200, stopAt: 128 * 1024, raw: true });
  try {
    const r = (await phpAsync(rawPhp(25, 600, 512 * 1024))) as { error: string; seconds: number };
    assert.match(r.error ?? '', /stopped sending part way through \(nothing came for 15 seconds\)/, JSON.stringify(r));
    assert.ok(r.seconds >= 14 && r.seconds < 40, `stopped after ${r.seconds} s`);
  } finally {
    await imap.close();
  }
});

test('a server that only trickles is stopped after the longest a conversation may take', { skip: !hasPhp && 'no PHP', timeout: 90000 }, async () => {
  // The longest set to 3 seconds for the test (10 minutes in use); 1 KB every 200 ms keeps data moving all along.
  const imap = await imapStandIn({ size: 1024 * 1024, chunk: 1024, every: 200, raw: true });
  try {
    const r = (await phpAsync(rawPhp(25, 3, 1024 * 1024))) as { error: string; seconds: number };
    assert.match(r.error, /sending so slowly that this did not finish in 1 minute, so the desktop stopped/, JSON.stringify(r));
    assert.ok(r.seconds >= 3 && r.seconds < 15, `stopped after ${r.seconds} s`);
  } finally {
    await imap.close();
  }
});
