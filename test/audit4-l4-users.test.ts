// Audit round 4, accounts: a damaged people file (server/lib/auth.php auth_users, auth_save_users).
// ACC4-P1-5 a people file (users.json) that read as {} or [] opened the first-owner set-up again: whoever finished it
// owned the server. A damaged, emptied or missing people file is never "no accounts yet" while a good copy is there.
// ACC4-P1-9 a cut-short people file locked everyone out with no earlier copy. A last good copy is kept on every write
// and put back (the damaged file kept aside); with no good copy the server says so and leaves the file as it was.
// Needs PHP: set PHP_BIN to its path, or have "php" on the PATH.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PHP, hasPhp, portFree } from './php-bin.ts';
import { tempDir } from './tmp.ts';

const noPhp = !hasPhp && 'no PHP';
// 3427: not used by any other test.
const PORT = 3427;
const BASE = `http://127.0.0.1:${PORT}`;
const data = tempDir('desktop-l4-users-');
const A = join(data, 'accounts');
const USERS = join(A, 'users.json');
const COPY = join(A, 'users.last-good.json');
// Stand-in passwords, made for this run.
const pass = () => `${randomBytes(9).toString('base64url')}-${randomBytes(9).toString('base64url')}`;
let php: ChildProcess | undefined;
const owner = { name: 'owner', password: pass(), id: '', cookie: '' };
const sam = { name: 'sam', password: pass(), id: '', cookie: '' };

type Answer = { status: number; json: any; text: string; cookie: string };
async function call(op: string, body?: unknown, cookie = ''): Promise<Answer> {
  const res = await fetch(`${BASE}/api/auth.php?op=${op}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Desktop-Store': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON: the test says so where it matters.
  }
  return { status: res.status, json, text, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] || cookie };
}
const login = async (who: { name: string; password: string }) => call('login', { name: who.name, password: who.password });
const forgetBrakes = () => {
  for (const f of ['throttle.json']) rmSync(join(A, f), { force: true });
};

before(async () => {
  if (noPhp) return;
  await portFree(PORT);
  php = spawn(PHP, ['-d', 'display_errors=0', '-d', 'log_errors=1', '-d', `error_log=${join(data, 'php-error.log')}`, '-S', `127.0.0.1:${PORT}`, '-t', 'public', 'server/dev-router.php'], {
    env: { ...process.env, DESKTOP_DATA_DIR: data, DESKTOP_MODELS_DIR: join(data, 'models') },
    stdio: 'ignore',
  });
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
  const made = await call('setup', { name: owner.name, password: owner.password });
  assert.equal(made.status, 200, made.text);
  owner.id = made.json.user.id;
  owner.cookie = made.cookie;
  const s = await call('user-create', { name: sam.name, display: sam.name, next: sam.password, password: owner.password }, owner.cookie);
  assert.equal(s.status, 200, s.text);
  sam.id = s.json.user.id;
  const signed = await login(sam);
  assert.equal(signed.status, 200, signed.text);
  sam.cookie = signed.cookie;
});

after(() => {
  php?.kill();
});

// ---- ACC4-P1-5 / P1-9: a damaged people file ------------------------------------------------------------------------

test('ACC4-P1-9: every write keeps a last good copy of the people file', { skip: noPhp }, () => {
  assert.ok(existsSync(COPY), 'a last good copy is kept');
  assert.deepEqual(JSON.parse(readFileSync(COPY, 'utf8')), JSON.parse(readFileSync(USERS, 'utf8')));
});

test('ACC4-P1-9: a cut-short people file is put back from the last good copy, and the damaged one is kept aside', { skip: noPhp }, async () => {
  forgetBrakes();
  const good = readFileSync(USERS);
  const cut = good.subarray(0, good.length >> 1);
  writeFileSync(USERS, cut);
  const r = await login(owner);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(JSON.parse(readFileSync(USERS, 'utf8')), JSON.parse(good.toString('utf8')), 'put back whole');
  const aside = readdirSync(A).filter(n => /^users\.damaged-\d+\.json$/.test(n));
  assert.equal(aside.length, 1, 'the damaged file is kept aside');
  assert.deepEqual(readFileSync(join(A, aside[0])), cut);
  rmSync(join(A, aside[0]));
});

test('ACC4-P1-5: a people file that reads as {} or [] never opens the first-owner set-up; it is put back from the last good copy', { skip: noPhp }, async () => {
  for (const empty of ['{}', '[]', '{"x":1}']) {
    forgetBrakes();
    const good = readFileSync(USERS);
    writeFileSync(USERS, empty);
    const st = await call('status');
    assert.notEqual(st.json?.setup, true, `status offers set-up over ${empty}: ${st.text}`);
    const s = await call('setup', { name: 'intruder', password: pass() });
    assert.notEqual(s.status, 200, 'set-up refused');
    assert.equal((await login(owner)).status, 200);
    assert.deepEqual(JSON.parse(readFileSync(USERS, 'utf8')), JSON.parse(good.toString('utf8')));
  }
  for (const n of readdirSync(A).filter(n => /^users\.damaged-\d+\.json$/.test(n))) rmSync(join(A, n));
});

test('ACC4-P1-5: a people file gone missing while a last good copy is there is put back, never offered for set-up', { skip: noPhp }, async () => {
  forgetBrakes();
  const good = readFileSync(USERS);
  rmSync(USERS);
  const st = await call('status');
  assert.notEqual(st.json?.setup, true, st.text);
  assert.equal((await login(owner)).status, 200);
  assert.deepEqual(readFileSync(USERS).length > 0, true);
  assert.deepEqual(JSON.parse(readFileSync(USERS, 'utf8')), JSON.parse(good.toString('utf8')));
});

test('ACC4-P1-5/P1-9: with no good copy, a damaged or emptied people file is refused in plain words and left as it was', { skip: noPhp }, async () => {
  const good = readFileSync(USERS);
  const copy = readFileSync(COPY);
  try {
    for (const bad of ['{}', '[]', good.subarray(0, 60).toString('utf8')]) {
      forgetBrakes();
      rmSync(COPY, { force: true });
      writeFileSync(USERS, bad);
      const st = await call('status');
      assert.notEqual(st.json?.setup, true, `status offers set-up: ${st.text}`);
      assert.ok(st.status >= 500, st.text);
      assert.match(st.json?.error ?? '', /damaged/);
      assert.ok(!/[A-Z]:\\|\/Users\//.test(st.text), 'no path in the words');
      const s = await call('setup', { name: 'intruder', password: pass() });
      assert.notEqual(s.status, 200, 'set-up refused');
      assert.equal(readFileSync(USERS, 'utf8'), bad, 'left as it was for the owner to mend');
      assert.ok(!existsSync(COPY), 'no copy made from a damaged file');
    }
  } finally {
    writeFileSync(USERS, good);
    writeFileSync(COPY, copy);
    forgetBrakes();
  }
  assert.equal((await login(owner)).status, 200);
});

test('ACC4-P1-9: a people file from before this version (no copy yet) gets its copy at the next read', { skip: noPhp }, async () => {
  rmSync(COPY);
  assert.equal((await call('status')).status, 200);
  assert.ok(existsSync(COPY));
  assert.deepEqual(JSON.parse(readFileSync(COPY, 'utf8')), JSON.parse(readFileSync(USERS, 'utf8')));
});

test('a right sign-in does not write the people file again (the hash was made again at every sign-in)', { skip: noPhp }, async () => {
  forgetBrakes();
  const before = readFileSync(USERS, 'utf8');
  assert.equal((await login(owner)).status, 200);
  assert.equal(readFileSync(USERS, 'utf8'), before);
});
