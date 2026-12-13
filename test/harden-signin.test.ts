// Hardening checks for sign-in and sessions against the real PHP server on a throw-away data folder: the cookie's flags,
// the session token never written down (not on the disk, not in a log, not in an answer's body), and the brakes on
// guessing not dodged with a forwarded address or another Host. (Two-step codes used once and braked even with the
// right password: test/auth.test.ts. Cross-site requests: test/audit3-server.test.ts.)
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3779: not used by any other test.
const PORT = 3779;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-harden-signin-');
const errorLog = join(data, 'php-error.log');
const PASS = 'copper-meadow-quarry-52';
let php: ChildProcess | null = null;

async function call(op: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any; cookie: string; text: string }> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
    method: 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, cookie: res.headers.get('set-cookie') ?? '', text };
}
/** A sign-in sent with a Host header of its own (fetch always sends the address's own). */
function loginAs(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ name: 'pat', password: PASS });
    const req = request({ host: '127.0.0.1', port: PORT, path: '/api/auth.php?op=login', method: 'POST', headers: { Host: host, 'X-Desktop-Store': '1', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const clearBrakes = () => rmSync(join(data, 'accounts', 'throttle.json'), { force: true });

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-d', 'log_errors=1', '-d', `error_log=${errorLog}`, '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], { env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_TEST_CAPTCHA: '1' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${BASE}/storage.json`); break; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.equal((await call('setup', { name: 'pat', password: PASS })).status, 200);
});

after(() => {
  php?.kill();
});

test('H4.1 the session cookie is HttpOnly, SameSite=Strict, for the whole site, and its token is written nowhere: not on the disk, not in a log, not in an answer', { skip: noPhp }, async () => {
  clearBrakes();
  const signIn = await call('login', { name: 'pat', password: PASS });
  assert.equal(signIn.status, 200);
  const set = signIn.cookie;
  assert.match(set, /;\s*HttpOnly/i);
  assert.match(set, /;\s*SameSite=Strict/i);
  assert.match(set, /;\s*path=\//i);
  // Plain http on this computer: not Secure (it could not be sent back). Over https the flag follows api_https().
  const token = set.split(';')[0].split('=')[1];
  assert.match(token, /^[0-9a-f]{64}$/, 'a 256-bit random token');
  assert.ok(!signIn.text.includes(token), 'the token is in the answer\'s body');
  // Some requests with the cookie, so sessions, history and "last seen" are written.
  const cookie = set.split(';')[0];
  for (const op of ['status', 'sessions', 'history']) {
    const r = await fetch(`${BASE}/api/auth.php?op=${op}`, { headers: { 'X-Desktop-Store': '1', Cookie: cookie } });
    const text = await r.text();
    assert.ok(!text.includes(token), `${op}'s answer holds the token`);
  }
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const f = join(dir, n);
      if (n.includes(token)) hits.push(`named ${f}`);
      if (statSync(f).isDirectory()) walk(f);
      else if (readFileSync(f, 'latin1').includes(token)) hits.push(`inside ${f.slice(data.length)}`);
    }
  };
  walk(data);
  assert.deepEqual(hits, [], 'the session token was written down');
  assert.ok(!existsSync(errorLog) || !readFileSync(errorLog, 'utf8').includes(token));
});

test('H4.3 the brakes are not dodged by a forwarded address (X-Forwarded-For, X-Real-IP, Client-IP, Forwarded) or another Host', { skip: noPhp }, async () => {
  clearBrakes();
  let held = 0;
  for (let i = 0; i < 12 && !held; i++) {
    const headers = { 'X-Forwarded-For': `203.0.113.${i}`, 'X-Real-IP': `198.51.100.${i}`, 'Client-IP': `192.0.2.${i}`, Forwarded: `for=203.0.113.${i}` };
    let r = await call('login', { name: 'pat', password: 'a-wrong-guess-1' }, headers);
    if (r.status === 428) {
      const c = await (await fetch(`${BASE}/api/auth.php?op=captcha`, { headers: { 'X-Desktop-Store': '1' } })).json();
      r = await call('login', { name: 'pat', password: 'a-wrong-guess-1', captchaId: c.id, captcha: c.answer }, headers);
    }
    if (r.status === 429) held = i + 1;
  }
  assert.equal(held, 6, `held after ${held} tries with a new forwarded address each time (5 wrong, then the hold)`);
  // Another Host name for this computer: the guard answers 403 before any try (so it cannot reset the count either).
  assert.equal(await loginAs('elsewhere.example'), 403);
  assert.equal(await loginAs(`localhost:${PORT}`), 429, 'the hold is the same under another of this computer\'s names');
  // The brakes file keeps addresses as the server saw them, never a forwarded one.
  const brakes = readFileSync(join(data, 'accounts', 'throttle.json'), 'utf8');
  assert.ok(!/203\.0\.113|198\.51\.100|192\.0\.2\./.test(brakes), 'a forwarded address reached the brakes');
  clearBrakes();
});
